import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  AgentRecordSchema,
  type AgentAuthStatus,
  type AgentCostClass,
  type AgentKind,
  type AgentRecord,
} from '@madh/contracts';
import { agentProcessEnvironment } from '../process-environment.js';

export interface AgentDescriptor {
  id: string;
  displayName: string;
  provider: string;
  kind: AgentKind;
  adapterId: string;
  desktopUiProfile?: 'workbuddy' | 'doubao';
  executablePath?: string;
  endpoint?: string;
  versionArgs?: string[];
  versionPattern?: string;
  authenticationProbe?: {
    args: string[];
    successPattern: string;
    failureMeansRequired?: boolean;
  };
  protocolProbe?: {
    args: string[];
    successPattern?: string;
  };
  authStatus: AgentAuthStatus;
  costClass: AgentCostClass;
  timeoutMs?: number;
  execution?: {
    args: string[];
    environment?: Record<string, string>;
    credentialEnvironment: Record<string, string>;
    timeoutMs?: number;
    cwd?: string;
    nativeSandboxStrategy?: 'codex-cli' | 'dsh-headless';
    readOnlyPaths?: string[];
    readWritePaths?: string[];
  };
}

interface ProcessResult {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

const MAX_PROBE_OUTPUT_BYTES = 64 * 1024;

function resolveExecutable(command: string): string | null {
  if (path.isAbsolute(command) || command.includes('\\') || command.includes('/')) {
    return existsSync(command) ? command : null;
  }

  try {
    const output = execFileSync('where.exe', [command], {
      encoding: 'utf8',
      timeout: 2_000,
      windowsHide: true,
    });
    return output.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? null;
  } catch {
    return null;
  }
}

async function runProcess(
  executable: string,
  args: string[],
  timeoutMs: number,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<ProcessResult> {
  const shellWrapper = /\.(?:cmd|bat)$/iu.test(executable);
  const command = shellWrapper ? 'powershell.exe' : executable;
  const commandArgs = shellWrapper
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$arguments = ConvertFrom-Json $env:MADH_PROBE_ARGS; & $env:MADH_PROBE_EXE @arguments; exit $LASTEXITCODE',
      ]
    : args;
  const probeEnv = shellWrapper
    ? {
        MADH_PROBE_EXE: executable,
        MADH_PROBE_ARGS: JSON.stringify(args),
      }
    : {};

  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      env: agentProcessEnvironment({ ...extraEnv, ...probeEnv }),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let outputExceeded = false;

    const append = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString('utf8');
      if (Buffer.byteLength(next, 'utf8') > MAX_PROBE_OUTPUT_BYTES) {
        outputExceeded = true;
        child.kill();
        return next.slice(0, MAX_PROBE_OUTPUT_BYTES);
      }
      return next;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });
    child.once('error', reject);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    timer.unref();

    child.once('exit', (exitCode) => {
      clearTimeout(timer);
      resolve({
        exitCode,
        timedOut: timedOut || outputExceeded,
        stdout,
        stderr,
      });
    });
  });
}

function firstVersionLine(
  stdout: string,
  stderr: string,
  pattern: string | undefined,
): string | null {
  const text = `${stdout}\n${stderr}`.trim();
  if (pattern) {
    try {
      const match = new RegExp(pattern, 'mu').exec(text);
      return match?.[1] ?? match?.[0] ?? null;
    } catch {
      return null;
    }
  }
  return text.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? null;
}

async function desktopVersion(executablePath: string): Promise<string | null> {
  try {
    const result = await runProcess(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '(Get-Item -LiteralPath $env:MADH_PROBE_PATH).VersionInfo.ProductVersion',
      ],
      2_000,
      { MADH_PROBE_PATH: executablePath },
    );
    return result.exitCode === 0 && result.stdout.trim()
      ? result.stdout.trim()
      : null;
  } catch {
    return null;
  }
}

function baseRecord(
  descriptor: AgentDescriptor,
  observedAt: string,
): AgentRecord {
  return {
    id: descriptor.id,
    displayName: descriptor.displayName,
    provider: descriptor.provider,
    kind: descriptor.kind,
    adapterId: descriptor.adapterId,
    source: 'user-descriptor',
    version: null,
    installLocation: descriptor.executablePath ?? null,
    endpoint: descriptor.endpoint ?? null,
    authStatus: descriptor.authStatus,
    verificationLevel: 'discovered',
    health: 'unknown',
    costClass: descriptor.costClass,
    capabilities: [],
    evidence: [],
    lastCheckedAt: observedAt,
  };
}

async function probeCli(
  descriptor: AgentDescriptor,
  record: AgentRecord,
): Promise<void> {
  if (!descriptor.executablePath) {
    record.evidence.push({
      kind: 'file',
      source: descriptor.id,
      summary: 'No executable path was configured',
      observedAt: record.lastCheckedAt,
    });
    return;
  }

  const executable = resolveExecutable(descriptor.executablePath);
  if (!executable) {
    record.health = 'offline';
    record.evidence.push({
      kind: 'file',
      source: descriptor.executablePath,
      summary: 'Executable was not found',
      observedAt: record.lastCheckedAt,
    });
    return;
  }

  record.installLocation = executable;
  record.evidence.push({
    kind: 'file',
    source: executable,
    summary: 'Executable exists',
    observedAt: record.lastCheckedAt,
  });

  const timeoutMs = descriptor.timeoutMs ?? 5_000;
  if (descriptor.versionArgs) {
    try {
      const versionResult = await runProcess(
        executable,
        descriptor.versionArgs,
        timeoutMs,
      );
      record.evidence.push({
        kind: 'process',
        source: `${executable} ${descriptor.versionArgs.join(' ')}`,
        summary: versionResult.timedOut
          ? 'Version probe timed out'
          : `Version probe exited ${String(versionResult.exitCode)}`,
        observedAt: record.lastCheckedAt,
      });
      if (!versionResult.timedOut && versionResult.exitCode === 0) {
        record.version = firstVersionLine(
          versionResult.stdout,
          versionResult.stderr,
          descriptor.versionPattern,
        );
        record.verificationLevel = 'executable';
        record.health = 'healthy';
        record.capabilities.push({
          id: 'cli.execute',
          name: 'CLI invocation',
          supported: true,
          evidence: 'Version probe exited successfully',
        });
      } else {
        record.health = 'degraded';
      }
    } catch {
      record.health = 'degraded';
    }
  }

  if (descriptor.authenticationProbe && record.verificationLevel === 'executable') {
    try {
      const authResult = await runProcess(
        executable,
        descriptor.authenticationProbe.args,
        timeoutMs,
      );
      const output = `${authResult.stdout}\n${authResult.stderr}`;
      const matches = new RegExp(
        descriptor.authenticationProbe.successPattern,
        'imu',
      ).test(output);
      if (authResult.exitCode === 0 && matches) {
        record.authStatus = 'authenticated';
      } else if (descriptor.authenticationProbe.failureMeansRequired) {
        record.authStatus = 'required';
      }
      record.evidence.push({
        kind: 'process',
        source: `${executable} ${descriptor.authenticationProbe.args.join(' ')}`,
        summary:
          record.authStatus === 'authenticated'
            ? 'Authentication status probe succeeded'
            : `Authentication status: ${record.authStatus}`,
        observedAt: record.lastCheckedAt,
      });
    } catch {
      record.authStatus = 'unknown';
    }
  }

  if (descriptor.protocolProbe && record.verificationLevel === 'executable') {
    try {
      const protocolResult = await runProcess(
        executable,
        descriptor.protocolProbe.args,
        timeoutMs,
      );
      const output = `${protocolResult.stdout}\n${protocolResult.stderr}`;
      const matches = descriptor.protocolProbe.successPattern
        ? new RegExp(descriptor.protocolProbe.successPattern, 'imu').test(output)
        : protocolResult.exitCode === 0;
      if (!protocolResult.timedOut && protocolResult.exitCode === 0 && matches) {
        record.evidence.push({
          kind: 'protocol',
          source: `${executable} ${descriptor.protocolProbe.args.join(' ')}`,
          summary: 'Official protocol startup probe succeeded',
          observedAt: record.lastCheckedAt,
        });
        record.capabilities.push({
          id: 'protocol.startup',
          name: 'Protocol startup',
          supported: true,
          evidence: 'Protocol startup probe succeeded',
        });
        if (
          record.authStatus === 'authenticated' ||
          record.authStatus === 'not_required'
        ) {
          record.verificationLevel = 'callable';
        }
      }
    } catch {
      record.health = 'degraded';
    }
  }
}

async function probeDesktop(
  descriptor: AgentDescriptor,
  record: AgentRecord,
): Promise<void> {
  if (!descriptor.executablePath || !existsSync(descriptor.executablePath)) {
    record.health = 'offline';
    record.evidence.push({
      kind: 'file',
      source: descriptor.executablePath ?? descriptor.id,
      summary: 'Desktop executable was not found',
      observedAt: record.lastCheckedAt,
    });
    return;
  }

  record.version = await desktopVersion(descriptor.executablePath);
  record.evidence.push({
    kind: 'file',
    source: descriptor.executablePath,
    summary: 'Desktop client executable exists; the application was not launched',
    observedAt: record.lastCheckedAt,
  });
  if (descriptor.endpoint) {
    try {
      const response = await fetch(descriptor.endpoint, {
        signal: AbortSignal.timeout(descriptor.timeoutMs ?? 2_000),
      });
      if (response.ok) {
        record.health = 'healthy';
        record.evidence.push({
          kind: 'protocol',
          source: descriptor.endpoint,
          summary: 'Controlled desktop automation endpoint responded',
          observedAt: record.lastCheckedAt,
        });
        record.capabilities.push({
          id: 'desktop.interact',
          name: 'Controlled desktop UI interaction',
          supported: true,
          evidence: 'Loopback CDP automation endpoint responded',
        });
        if (
          record.authStatus === 'authenticated' ||
          record.authStatus === 'not_required'
        ) {
          record.verificationLevel = 'callable';
        }
      }
    } catch {
      record.health = 'degraded';
    }
  }
}

async function probeEndpoint(
  descriptor: AgentDescriptor,
  record: AgentRecord,
): Promise<void> {
  if (!descriptor.endpoint) {
    record.health = 'offline';
    record.evidence.push({
      kind: 'network',
      source: descriptor.id,
      summary: 'No endpoint was configured',
      observedAt: record.lastCheckedAt,
    });
    return;
  }

  try {
    const response = await fetch(descriptor.endpoint, {
      method: 'GET',
      signal: AbortSignal.timeout(descriptor.timeoutMs ?? 2_000),
    });
    record.health = response.ok ? 'healthy' : 'degraded';
    record.evidence.push({
      kind: 'network',
      source: descriptor.endpoint,
      summary: `Reachability probe returned HTTP ${response.status}; protocol/auth not verified`,
      observedAt: record.lastCheckedAt,
    });
  } catch {
    record.health = 'offline';
    record.evidence.push({
      kind: 'network',
      source: descriptor.endpoint,
      summary: 'Endpoint was not reachable',
      observedAt: record.lastCheckedAt,
    });
  }
}

export async function discoverAgent(
  descriptor: AgentDescriptor,
  now: () => Date = () => new Date(),
): Promise<AgentRecord> {
  const observedAt = now().toISOString();
  const record = baseRecord(descriptor, observedAt);

  if (descriptor.kind === 'cli') {
    await probeCli(descriptor, record);
  } else if (descriptor.kind === 'desktop') {
    await probeDesktop(descriptor, record);
  } else {
    await probeEndpoint(descriptor, record);
  }

  return AgentRecordSchema.parse(record);
}
