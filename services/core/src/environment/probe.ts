import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  EnvironmentToolRecordSchema,
  type EnvironmentArchitecture,
  type EnvironmentCategory,
  type EnvironmentCapability,
  type EnvironmentPathCandidate,
  type EnvironmentToolRecord,
} from '@madh/contracts';

const MAX_PROBE_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 2_000;
const DEFAULT_PATH_EXTENSIONS = ['.COM', '.EXE', '.BAT', '.CMD'];
const WINDOWS_POWERSHELL = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
const WINDOWS_TASKKILL = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'taskkill.exe',
);

export interface EnvironmentProbeCapability {
  id: string;
  name: string;
}

export interface EnvironmentProbeDescriptor {
  id: string;
  displayName: string;
  category: EnvironmentCategory;
  commands: string[];
  extraPaths?: string[];
  versionArgs: string[];
  versionPattern?: string;
  minimumVersion?: string;
  smokeArgs?: string[];
  timeoutMs?: number;
  provides?: EnvironmentProbeCapability[];
}

export interface EnvironmentProbeOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  now?: () => Date;
}

interface ResolvedCandidate {
  path: string;
  source: EnvironmentPathCandidate['source'];
  order: number;
}

interface ProcessProbeResult {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

function decodeOutput(buffer: Buffer): string {
  if (buffer.length < 2) {
    return buffer.toString('utf8');
  }
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  const sample = buffer.subarray(0, Math.min(buffer.length, 512));
  let oddNulls = 0;
  let evenNulls = 0;
  for (let index = 1; index < sample.length; index += 2) {
    if (sample[index] === 0) {
      oddNulls += 1;
    }
    if (sample[index - 1] === 0) {
      evenNulls += 1;
    }
  }
  if (oddNulls > sample.length / 4) {
    return buffer.toString('utf16le');
  }
  if (evenNulls > sample.length / 4) {
    return buffer.subarray(1).toString('utf16le');
  }
  return buffer.toString('utf8');
}

function splitPathList(value: string | undefined): string[] {
  return value
    ? value
        .split(path.delimiter)
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

function commandNames(command: string, env: NodeJS.ProcessEnv): string[] {
  if (
    path.isAbsolute(command) ||
    command.includes('\\') ||
    command.includes('/')
  ) {
    return [command];
  }

  if (path.extname(command)) {
    return [command];
  }

  const extensions = (env.PATHEXT ?? DEFAULT_PATH_EXTENSIONS.join(';'))
    .split(';')
    .map((extension) => extension.trim().toLowerCase())
    .filter(Boolean);
  return [
    ...extensions.map((extension) => `${command}${extension}`),
    command,
  ];
}

function resolveCandidates(
  descriptor: EnvironmentProbeDescriptor,
  env: NodeJS.ProcessEnv,
): ResolvedCandidate[] {
  const seen = new Set<string>();
  const candidates: ResolvedCandidate[] = [];
  const pathDirectories = splitPathList(env.PATH);

  for (const command of descriptor.commands) {
    const names = commandNames(command, env);
    if (path.isAbsolute(command) || command.includes('\\') || command.includes('/')) {
      if (existsSync(command)) {
        const normalized = path.resolve(command).toLowerCase();
        if (!seen.has(normalized)) {
          seen.add(normalized);
          candidates.push({
            path: path.resolve(command),
            source: 'configured',
            order: candidates.length,
          });
        }
      }
      continue;
    }

    for (const directory of pathDirectories) {
      for (const name of names) {
        const candidatePath = path.join(directory, name);
        if (!existsSync(candidatePath)) {
          continue;
        }
        const normalized = path.resolve(candidatePath).toLowerCase();
        if (seen.has(normalized)) {
          continue;
        }
        seen.add(normalized);
        candidates.push({
          path: path.resolve(candidatePath),
          source: 'path',
          order: candidates.length,
        });
        break;
      }
    }
  }

  for (const configuredPath of descriptor.extraPaths ?? []) {
    if (!existsSync(configuredPath)) {
      continue;
    }
    const normalized = path.resolve(configuredPath).toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    candidates.push({
      path: path.resolve(configuredPath),
      source: 'configured',
      order: candidates.length,
    });
  }

  return candidates;
}

async function runProcess(
  executable: string,
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<ProcessProbeResult> {
  const shellWrapper = /\.(?:cmd|bat)$/iu.test(executable);
  const command = shellWrapper ? WINDOWS_POWERSHELL : executable;
  const commandArgs = shellWrapper
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$arguments = ConvertFrom-Json $env:MADH_ENV_ARGS; & $env:MADH_ENV_EXE @arguments; exit $LASTEXITCODE',
      ]
    : args;
  const probeEnv = shellWrapper
    ? {
        MADH_ENV_EXE: executable,
        MADH_ENV_ARGS: JSON.stringify(args),
      }
    : {};

  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd,
      env: { ...env, ...probeEnv },
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let stderr: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let timedOut = false;
    let outputExceeded = false;
    let termination: Promise<void> | null = null;
    const terminate = () => {
      termination ??= terminateProcessTree(child);
    };

    const append = (
      current: Buffer<ArrayBufferLike>,
      chunk: Buffer,
    ): Buffer<ArrayBufferLike> => {
      const next = Buffer.concat([current, chunk]);
      if (next.length > MAX_PROBE_OUTPUT_BYTES) {
        outputExceeded = true;
        terminate();
        return next.subarray(0, MAX_PROBE_OUTPUT_BYTES);
      }
      return next;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });
    child.once('error', async (error) => {
      clearTimeout(timer);
      await termination;
      reject(error);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();

    child.once('exit', async (exitCode) => {
      clearTimeout(timer);
      await termination;
      resolve({
        exitCode,
        timedOut: timedOut || outputExceeded,
        stdout: decodeOutput(stdout),
        stderr: decodeOutput(stderr),
      });
    });
  });
}

function parseVersion(
  stdout: string,
  stderr: string,
  pattern: string | undefined,
): string | null {
  const output = `${stdout}\n${stderr}`.trim();
  if (!output) {
    return null;
  }
  if (pattern) {
    try {
      const match = new RegExp(pattern, 'mu').exec(output);
      return match?.[1] ?? match?.[0] ?? null;
    } catch {
      return null;
    }
  }
  return (
    /\bv?(\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?)\b/u.exec(output)?.[1] ??
    null
  );
}

function compareVersions(left: string, right: string): number {
  const leftParts = left
    .match(/\d+/gu)
    ?.slice(0, 4)
    .map(Number) ?? [0];
  const rightParts = right
    .match(/\d+/gu)
    ?.slice(0, 4)
    .map(Number) ?? [0];
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  return 0;
}

function detectArchitecture(executablePath: string): EnvironmentArchitecture {
  if (path.extname(executablePath).toLowerCase() !== '.exe') {
    return 'unknown';
  }
  try {
    if (statSync(executablePath).size < 64) {
      return 'unknown';
    }
    const descriptor = openSync(executablePath, 'r');
    try {
      const header = Buffer.alloc(64);
      readSync(descriptor, header, 0, header.length, 0);
      if (header.toString('ascii', 0, 2) !== 'MZ') {
        return 'unknown';
      }
      const peOffset = header.readUInt32LE(0x3c);
      const machine = Buffer.alloc(6);
      readSync(descriptor, machine, 0, machine.length, peOffset);
      if (machine.toString('ascii', 0, 4) !== 'PE\u0000\u0000') {
        return 'unknown';
      }
      return (
        {
          0x014c: 'x86',
          0x8664: 'x64',
          0xaa64: 'arm64',
        } as Record<number, EnvironmentArchitecture>
      )[machine.readUInt16LE(4)] ?? 'unknown';
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return 'unknown';
  }
}

function toolCapabilities(
  descriptor: EnvironmentProbeDescriptor,
  supported: boolean,
  evidence: string,
): EnvironmentCapability[] {
  return (descriptor.provides ?? []).map((capability) => ({
    ...capability,
    supported,
    evidence,
  }));
}

function terminateProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (process.platform !== 'win32' || pid === undefined) {
    child.kill();
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const killer = spawn(
      WINDOWS_TASKKILL,
      ['/PID', String(pid), '/T', '/F'],
      {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      },
    );
    killer.once('error', () => {
      child.kill();
      resolve();
    });
    killer.once('exit', () => resolve());
  });
}

export async function probeEnvironmentTool(
  descriptor: EnvironmentProbeDescriptor,
  options: EnvironmentProbeOptions = {},
): Promise<EnvironmentToolRecord> {
  const startedAt = Date.now();
  const detectedAt = (options.now ?? (() => new Date()))().toISOString();
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const timeoutMs = descriptor.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const resolved = resolveCandidates(descriptor, env);
  const diagnostics: string[] = [];
  const evidence: EnvironmentToolRecord['evidence'] = [];

  if (resolved.length === 0) {
    diagnostics.push(
      `Command not found on PATH or configured paths: ${descriptor.commands.join(', ') || '(none)'}`,
    );
    return EnvironmentToolRecordSchema.parse({
      id: descriptor.id,
      displayName: descriptor.displayName,
      category: descriptor.category,
      state: 'missing',
      installed: false,
      executable: false,
      versionRecognized: false,
      versionCompatible: null,
      runnable: null,
      selectedPath: null,
      source: 'not_found',
      version: null,
      architecture: 'unknown',
      versionArgs: descriptor.versionArgs,
      pathCandidates: [],
      pathConflict: false,
      diagnostics,
      evidence,
      capabilities: toolCapabilities(
        descriptor,
        false,
        'Tool was not found',
      ),
      detectedAt,
      durationMs: Date.now() - startedAt,
    });
  }

  const candidates: EnvironmentPathCandidate[] = [];
  for (const candidate of resolved) {
    evidence.push({
      kind: 'file',
      source: candidate.path,
      summary: `Executable candidate discovered through ${candidate.source}`,
      observedAt: detectedAt,
    });
    try {
      const result = await runProcess(
        candidate.path,
        descriptor.versionArgs,
        timeoutMs,
        env,
        cwd,
      );
      const version = result.timedOut
        ? null
        : parseVersion(
            result.stdout,
            result.stderr,
            descriptor.versionPattern,
          );
      const executable =
        !result.timedOut && result.exitCode === 0 && version !== null;
      let error: string | null = null;
      if (result.timedOut) {
        error = 'Version probe timed out or exceeded its output limit';
        diagnostics.push(`${candidate.path}: ${error}`);
      } else if (result.exitCode !== 0) {
        error = `Version probe exited ${String(result.exitCode)}`;
        diagnostics.push(`${candidate.path}: ${error}`);
      } else if (version === null) {
        error = 'Version output was not recognized';
        diagnostics.push(`${candidate.path}: ${error}`);
      }
      evidence.push({
        kind: 'process',
        source: `${candidate.path} ${descriptor.versionArgs.join(' ')}`,
        summary: executable
          ? `Version probe recognized ${version ?? 'an unknown value'}`
          : (error ?? 'Version probe did not establish executable state'),
        observedAt: detectedAt,
      });
      candidates.push({
        path: candidate.path,
        source: candidate.source,
        order: candidate.order,
        executable,
        version,
        error,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Process probe failed';
      diagnostics.push(`${candidate.path}: ${message}`);
      candidates.push({
        path: candidate.path,
        source: candidate.source,
        order: candidate.order,
        executable: false,
        version: null,
        error: message,
      });
    }
  }

  const selected = candidates.find((candidate) => candidate.executable) ?? null;
  const version = selected?.version ?? null;
  const versionCompatible =
    descriptor.minimumVersion && version
      ? compareVersions(version, descriptor.minimumVersion) >= 0
      : null;
  let runnable: boolean | null = null;

  if (selected && descriptor.smokeArgs) {
    try {
      const smoke = await runProcess(
        selected.path,
        descriptor.smokeArgs,
        timeoutMs,
        env,
        cwd,
      );
      runnable = !smoke.timedOut && smoke.exitCode === 0;
      evidence.push({
        kind: 'process',
        source: `${selected.path} ${descriptor.smokeArgs.join(' ')}`,
        summary: runnable
          ? 'Read-only smoke probe succeeded'
          : 'Read-only smoke probe failed',
        observedAt: detectedAt,
      });
      if (!runnable) {
        diagnostics.push(`${selected.path}: smoke probe failed`);
      }
    } catch (error) {
      runnable = false;
      diagnostics.push(
        error instanceof Error ? error.message : 'Smoke probe failed',
      );
    }
  }

  if (candidates.length > 1) {
    diagnostics.push(
      `PATH conflict: ${candidates.length} distinct executable candidates were found`,
    );
  }

  const executable = selected !== null;
  const versionRecognized = version !== null;
  const state =
    executable &&
    versionRecognized &&
    versionCompatible !== false &&
    runnable !== false
      ? 'ready'
      : 'degraded';

  return EnvironmentToolRecordSchema.parse({
    id: descriptor.id,
    displayName: descriptor.displayName,
    category: descriptor.category,
    state,
    installed: true,
    executable,
    versionRecognized,
    versionCompatible,
    runnable,
    selectedPath: selected?.path ?? null,
    source: selected?.source ?? candidates[0]?.source ?? 'not_found',
    version,
    architecture: selected
      ? detectArchitecture(selected.path)
      : 'unknown',
    versionArgs: descriptor.versionArgs,
    pathCandidates: candidates,
    pathConflict: candidates.length > 1,
    diagnostics,
    evidence,
    capabilities: toolCapabilities(
      descriptor,
      executable &&
        versionCompatible !== false &&
        runnable !== false,
      executable
        ? 'Supported by executable and version evidence'
        : 'No executable candidate established support',
    ),
    detectedAt,
    durationMs: Date.now() - startedAt,
  });
}
