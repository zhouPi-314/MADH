import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ServiceStartupError,
  ServiceSupervisor,
} from './service-supervisor.js';

const temporaryDirectories: string[] = [];
const coreEntry = fileURLToPath(
  new URL('../../../services/core/dist/main.js', import.meta.url),
);
const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as string;

async function createRuntimePaths() {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-desktop-'));
  temporaryDirectories.push(directory);
  const uiDirectory = path.join(directory, 'ui');
  await mkdir(uiDirectory, { recursive: true });
  await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');
  return {
    directory,
    dataDirectory: path.join(directory, 'data'),
    uiDirectory,
  };
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(
  assertion: () => boolean | Promise<boolean>,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await assertion()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('condition was not met before timeout');
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('ServiceSupervisor', () => {
  it('times out after malformed startup output', async () => {
    const runtime = await createRuntimePaths();
    const malformedEntry = path.join(runtime.directory, 'malformed.mjs');
    await writeFile(
      malformedEntry,
      "process.stdout.write('not-json\\n'); setInterval(() => {}, 1000);",
    );
    const supervisor = new ServiceSupervisor({
      executablePath: process.execPath,
      serviceEntryPath: malformedEntry,
      dataDirectory: runtime.dataDirectory,
      uiDirectory: runtime.uiDirectory,
      bootstrapToken: 'test-bootstrap-token-1234567890',
      startupTimeoutMs: 250,
    });

    const error = await supervisor.start().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServiceStartupError);
    expect(error).toMatchObject({
      code: 'invalid_ready_message',
    });
    expect(supervisor.pid).toBeNull();
  });

  it('returns a typed error when the service executable cannot start', async () => {
    const runtime = await createRuntimePaths();
    const supervisor = new ServiceSupervisor({
      executablePath: path.join(runtime.directory, 'missing.exe'),
      serviceEntryPath: coreEntry,
      dataDirectory: runtime.dataDirectory,
      uiDirectory: runtime.uiDirectory,
      bootstrapToken: 'test-bootstrap-token-1234567890',
      startupTimeoutMs: 500,
    });

    const error = await supervisor.start().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServiceStartupError);
    expect(error).toMatchObject({ code: 'spawn_failed' });
    expect(supervisor.pid).toBeNull();
  });

  it('terminates a service that never emits a ready message', async () => {
    const runtime = await createRuntimePaths();
    const silentEntry = path.join(runtime.directory, 'silent.mjs');
    await writeFile(silentEntry, 'setInterval(() => {}, 1000);');
    const supervisor = new ServiceSupervisor({
      executablePath: process.execPath,
      serviceEntryPath: silentEntry,
      dataDirectory: runtime.dataDirectory,
      uiDirectory: runtime.uiDirectory,
      bootstrapToken: 'test-bootstrap-token-1234567890',
      startupTimeoutMs: 100,
    });

    const error = await supervisor.start().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServiceStartupError);
    expect(error).toMatchObject({ code: 'startup_timeout' });
    expect(supervisor.pid).toBeNull();
  });

  it('starts the real service, exposes health, and stops the owned process', async () => {
    const runtime = await createRuntimePaths();
    const supervisor = new ServiceSupervisor({
      executablePath: process.execPath,
      serviceEntryPath: coreEntry,
      dataDirectory: runtime.dataDirectory,
      uiDirectory: runtime.uiDirectory,
      bootstrapToken: 'test-bootstrap-token-1234567890',
      startupTimeoutMs: 5_000,
    });

    try {
      const ready = await supervisor.start();
      expect(ready).toMatchObject({
        type: 'ready',
        service: 'madh-core',
        schemaVersion: '1.0',
      });
      expect(supervisor.pid).toEqual(expect.any(Number));

      const health = await fetch(`${supervisor.baseUrl}/api/v1/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({
        status: 'ok',
        service: 'madh-core',
      });
      const boundAddresses = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `@(Get-NetTCPConnection -State Listen -LocalPort ${ready.port} | Select-Object -ExpandProperty LocalAddress)`,
        ],
        { encoding: 'utf8' },
      )
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
      expect(boundAddresses).toEqual(['127.0.0.1']);

      const status = await fetch(`${supervisor.baseUrl}/api/v1/status`);
      expect(status.status).toBe(401);
    } finally {
      const pid = supervisor.pid;
      await supervisor.stop();
      if (pid !== null) {
        await waitFor(() => !processExists(pid));
      }
    }
  });

  it('self-terminates the service when its parent process exits', async () => {
    const runtime = await createRuntimePaths();
    const harness = path.join(runtime.directory, 'parent-harness.mjs');
    await writeFile(
      harness,
      `
        import { spawn } from 'node:child_process';
        const child = spawn(process.execPath, [${JSON.stringify(coreEntry)}], {
          env: {
            ...process.env,
            MADH_DATA_DIR: ${JSON.stringify(runtime.dataDirectory)},
            MADH_UI_DIR: ${JSON.stringify(runtime.uiDirectory)},
            MADH_BOOTSTRAP_TOKEN: 'test-bootstrap-token-1234567890',
            MADH_PARENT_PID: String(process.pid),
            MADH_PORT: '0',
          },
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        child.stdout.once('data', (chunk) => {
          const ready = JSON.parse(String(chunk).trim());
          process.stdout.write(JSON.stringify({ pid: child.pid, ready }));
          process.exit(0);
        });
      `,
    );

    const helper = spawn(process.execPath, [harness], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let output = '';
    for await (const chunk of helper.stdout) {
      output += String(chunk);
    }
    const parsed = JSON.parse(output.trim()) as {
      pid: number;
      ready: { type: string };
    };
    expect(parsed.ready.type).toBe('ready');

    try {
      await waitFor(() => !processExists(parsed.pid), 4_000);
    } finally {
      if (processExists(parsed.pid)) {
        process.kill(parsed.pid);
      }
    }
  }, 10_000);

  it('runs the real service with Electron embedded Node', async () => {
    const runtime = await createRuntimePaths();
    const supervisor = new ServiceSupervisor({
      executablePath: electronExecutable,
      serviceEntryPath: coreEntry,
      dataDirectory: runtime.dataDirectory,
      uiDirectory: runtime.uiDirectory,
      bootstrapToken: 'test-bootstrap-token-1234567890',
      startupTimeoutMs: 8_000,
      electronRunAsNode: true,
    });

    try {
      await supervisor.start();
      const health = await fetch(`${supervisor.baseUrl}/api/v1/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({
        status: 'ok',
        database: { journalMode: 'wal' },
      });
    } finally {
      await supervisor.stop();
    }
  }, 15_000);
});
