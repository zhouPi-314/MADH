import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import type { SecureCredentialStore } from '../security/credentials.js';
import type {
  AgentExecutionOutput,
  AgentExecutor,
} from './runtime.js';
import { inspectExecutionCwd } from '../tasks/workspace.js';
import {
  setProcessTreePaused,
  terminateProcessTree,
} from './windows-process-control.js';
import { agentProcessEnvironment } from '../process-environment.js';
import {
  buildNativeSandboxEnvironment,
  mergeNativeSandboxArgs,
  parseCodexJsonOutput,
  parseDshJsonOutput,
  type NativeSandboxStrategy,
} from './native-sandbox.js';

const MAX_CAPTURE_BYTES = 64 * 1024;
const POWERSHELL = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

export interface ProcessAgentExecutorOptions {
  agentId: string;
  adapterId: string;
  executablePath: string;
  args?: string[];
  environment?: Record<string, string>;
  credentialEnvironment?: Record<string, string>;
  credentials: Pick<SecureCredentialStore, 'get'>;
  sandboxRunnerPath: string;
  sandboxReadOnlyPaths?: string[];
  sandboxReadWritePaths?: string[];
  nativeSandboxStrategy?: NativeSandboxStrategy;
  timeoutMs?: number;
  cwd?: string;
}

function appendBounded(
  current: string,
  chunk: Buffer,
): { value: string; exceeded: boolean } {
  const next = current + chunk.toString('utf8');
  if (Buffer.byteLength(next, 'utf8') > MAX_CAPTURE_BYTES) {
    return {
      value: Buffer.from(next, 'utf8').subarray(0, MAX_CAPTURE_BYTES).toString(
        'utf8',
      ),
      exceeded: true,
    };
  }
  return { value: next, exceeded: false };
}

export function createProcessAgentExecutor(
  options: ProcessAgentExecutorOptions,
): AgentExecutor {
  if (!path.isAbsolute(options.executablePath)) {
    throw new Error('Process executor executablePath must be absolute');
  }

  return {
    agentId: options.agentId,
    adapterId: options.adapterId,
    requiredPermissions: [
      'process.spawn',
      'workspace.read',
      ...((options.sandboxReadOnlyPaths?.length ?? 0) > 0
        ? ['filesystem.read']
        : []),
      ...((options.sandboxReadWritePaths?.length ?? 0) > 0
        ? ['filesystem.write']
        : []),
    ],
    async execute(request, signal): Promise<AgentExecutionOutput> {
      if (!existsSync(options.executablePath)) {
        throw new Error(`Agent executable was not found: ${options.executablePath}`);
      }
      if (signal.aborted) {
        throw new Error('Execution adapter aborted before start');
      }

      const credentialEntries = await Promise.all(
        Object.entries(options.credentialEnvironment ?? {}).map(
          async ([name, key]) => {
            if (!/^[A-Z][A-Z0-9_]{0,127}$/u.test(name)) {
              throw new Error(`Invalid credential environment name: ${name}`);
            }
            const value = await options.credentials.get(key);
            if (value === null) {
              throw new Error(`Credential was not found: ${key}`);
            }
            return [name, value] as const;
          },
        ),
      );

      const args = options.args ?? [];
      const shellWrapper = /\.(?:cmd|bat)$/iu.test(options.executablePath);
      const wrappedCommand = shellWrapper
        ? POWERSHELL
        : options.executablePath;
      const wrappedArgs = shellWrapper
        ? [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '$arguments = ConvertFrom-Json $env:MADH_EXECUTION_ARGS; & $env:MADH_EXECUTION_EXE @arguments; exit $LASTEXITCODE',
          ]
        : args;
      const startedAt = Date.now();
      const cwd = await inspectExecutionCwd(
        request.workspaceRoot,
        options.cwd,
      );
      const readOnlyPaths =
        request.sandbox.filesystemAccess === 'none'
          ? []
          : options.sandboxReadOnlyPaths ?? [];
      const readWritePaths =
        request.sandbox.filesystemAccess === 'write'
          ? options.sandboxReadWritePaths ?? []
          : [];
      const nativeSandbox = options.nativeSandboxStrategy;
      const launchCommand = nativeSandbox
        ? shellWrapper
          ? wrappedCommand
          : options.executablePath
        : wrappedCommand;
      const launchArgs = nativeSandbox
        ? shellWrapper
          ? wrappedArgs
          : mergeNativeSandboxArgs(nativeSandbox, args, request.sandbox)
        : wrappedArgs;
      const command = options.sandboxRunnerPath;
      const commandArgs: string[] = [];
      const childEnvironment = agentProcessEnvironment({
        ...(options.environment ?? {}),
        ...Object.fromEntries(credentialEntries),
        ...(nativeSandbox
          ? buildNativeSandboxEnvironment(
              nativeSandbox,
              request.sandbox,
            )
          : {}),
        MADH_SANDBOX_MODE: nativeSandbox ? 'native' : 'appcontainer',
        MADH_SANDBOX_IDENTITY: `madh.agent.${request.executionId}`,
        MADH_SANDBOX_WORKSPACE: request.workspaceRoot,
        MADH_SANDBOX_ACCESS: request.sandbox.workspaceAccess,
        MADH_SANDBOX_NETWORK: request.sandbox.network,
        MADH_SANDBOX_CWD: cwd,
        MADH_SANDBOX_TIMEOUT_MS: String(
          options.timeoutMs ?? 5 * 60 * 1_000,
        ),
        MADH_SANDBOX_EXECUTABLE: launchCommand,
        MADH_SANDBOX_TOOL_ROOT: path.dirname(options.executablePath),
        MADH_SANDBOX_ARGS_JSON: JSON.stringify(launchArgs),
        MADH_SANDBOX_READ_ONLY_PATHS_JSON: JSON.stringify(readOnlyPaths),
        MADH_SANDBOX_READ_WRITE_PATHS_JSON:
          JSON.stringify(readWritePaths),
        ...(shellWrapper
          ? {
              MADH_EXECUTION_EXE: options.executablePath,
              MADH_EXECUTION_ARGS: JSON.stringify(args),
            }
          : {}),
      });
      return new Promise<AgentExecutionOutput>((resolve, reject) => {
        const child = spawn(command, commandArgs, {
          cwd,
          env: childEnvironment,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        request.onControl?.({
          async pause() {
            if (settled || aborted || child.exitCode !== null) {
              throw new Error('Execution process is not running');
            }
            await setProcessTreePaused(child.pid as number, true);
          },
          async resume() {
            if (settled || aborted || child.exitCode !== null) {
              throw new Error('Execution process is not running');
            }
            await setProcessTreePaused(child.pid as number, false);
          },
        });
        let stdout = '';
        let stderr = '';
        let outputExceeded = false;
        let aborted = false;
        let settled = false;
        const stopTree = () => {
          if (!child.pid) {
            child.kill('SIGKILL');
            return;
          }
          void terminateProcessTree(child.pid).catch(() => {
            child.kill('SIGKILL');
          });
        };

        const onAbort = () => {
          if (settled) {
            return;
          }
          aborted = true;
          stopTree();
        };
        signal.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
          aborted = true;
          stopTree();
        }, options.timeoutMs ?? 5 * 60 * 1_000);
        timer.unref();

        const finish = (
          error: Error | null,
          exitCode: number | null,
        ) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          if (aborted) {
            reject(new Error('Execution adapter aborted'));
            return;
          }
          if (outputExceeded) {
            reject(new Error('Execution adapter output exceeded the limit'));
            return;
          }
          if (error || exitCode !== 0) {
            reject(
              new Error(
                error?.message ||
                  `Agent process exited ${String(exitCode)}: ${stderr.trim() || 'no diagnostic output'}`,
              ),
            );
            return;
          }
          const parsed =
            nativeSandbox === 'codex-cli'
              ? parseCodexJsonOutput(stdout)
              : nativeSandbox === 'dsh-headless'
                ? parseDshJsonOutput(stdout)
              : null;
          const summary =
            parsed?.summary ||
            stdout.trim() ||
            stderr.trim() ||
            'Agent completed without output';
          resolve({
            summary,
            artifacts: [],
            testResults: [],
            usage: parsed
              ? {
                  trust: 'actual',
                  inputTokens: parsed.inputTokens,
                  outputTokens: parsed.outputTokens,
                  costUsd: null,
                  durationMs: Math.max(0, Date.now() - startedAt),
                }
              : {
                  trust: 'unavailable',
                  inputTokens: null,
                  outputTokens: null,
                  costUsd: null,
                  durationMs: Math.max(0, Date.now() - startedAt),
                },
          });
        };

        child.stdout.on('data', (chunk: Buffer) => {
          const appended = appendBounded(stdout, chunk);
          stdout = appended.value;
          if (appended.exceeded) {
            outputExceeded = true;
            stopTree();
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          const appended = appendBounded(stderr, chunk);
          stderr = appended.value;
          if (appended.exceeded) {
            outputExceeded = true;
            stopTree();
          }
        });
        child.once('error', (error) => finish(error, null));
        child.once('exit', (code) => finish(null, code));
        child.stdin.end(request.instruction, 'utf8');
      });
    },
  };
}
