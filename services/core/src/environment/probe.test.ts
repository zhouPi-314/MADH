import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  probeEnvironmentTool,
  type EnvironmentProbeDescriptor,
} from './probe.js';

const temporaryDirectories: string[] = [];

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-env-probe-'));
  temporaryDirectories.push(directory);
  return directory;
}

function descriptor(
  overrides: Partial<EnvironmentProbeDescriptor> = {},
): EnvironmentProbeDescriptor {
  return {
    id: 'runtime.fixture',
    displayName: 'Fixture Runtime',
    category: 'runtime',
    commands: ['fixture-runtime'],
    versionArgs: ['--version'],
    versionPattern: '^(\\d+\\.\\d+\\.\\d+)$',
    timeoutMs: 2_000,
    ...overrides,
  };
}

async function writeWindowsCommand(
  directory: string,
  version: string,
): Promise<void> {
  await writeFile(
    path.join(directory, 'fixture-runtime.cmd'),
    `@echo ${version}\r\n`,
  );
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('probeEnvironmentTool', () => {
  it('reports a missing command without fabricating executable state', async () => {
    const record = await probeEnvironmentTool(
      descriptor({ commands: ['madh-command-that-does-not-exist'] }),
      { env: { ...process.env, PATH: '' } },
    );

    expect(record).toMatchObject({
      installed: false,
      executable: false,
      state: 'missing',
      selectedPath: null,
      runnable: null,
    });
    expect(record.diagnostics.join(' ')).toMatch(/not found/i);
  });

  it('keeps every PATH candidate and exposes a conflict', async () => {
    const first = await createTemporaryDirectory();
    const second = await createTemporaryDirectory();
    await writeWindowsCommand(first, '1.2.3');
    await writeWindowsCommand(second, '1.2.4');

    const record = await probeEnvironmentTool(
      descriptor(),
      {
        env: {
          ...process.env,
          PATH: `${first}${path.delimiter}${second}`,
          PATHEXT: '.CMD;.EXE',
        },
      },
    );

    expect(record.installed).toBe(true);
    expect(record.executable).toBe(true);
    expect(record.version).toBe('1.2.3');
    expect(record.pathConflict).toBe(true);
    expect(record.pathCandidates).toHaveLength(2);
    expect(record.pathCandidates.map((candidate) => candidate.version)).toEqual([
      '1.2.3',
      '1.2.4',
    ]);
  });

  it('prefers the executable PATHEXT match over an extensionless sibling', async () => {
    const directory = await createTemporaryDirectory();
    await writeWindowsCommand(directory, '2.3.4');
    await writeFile(path.join(directory, 'fixture-runtime'), '#!/bin/sh\n');

    const record = await probeEnvironmentTool(descriptor(), {
      env: {
        ...process.env,
        PATH: directory,
        PATHEXT: '.CMD;.EXE',
      },
    });

    expect(record.pathCandidates).toHaveLength(1);
    expect(record.pathCandidates[0]?.path).toMatch(/\.cmd$/iu);
  });

  it('marks a parsed version below the compatibility floor as degraded', async () => {
    const directory = await createTemporaryDirectory();
    await writeWindowsCommand(directory, '1.2.3');

    const record = await probeEnvironmentTool(
      descriptor({ minimumVersion: '2.0.0' }),
      {
        env: {
          ...process.env,
          PATH: directory,
          PATHEXT: '.CMD;.EXE',
        },
      },
    );

    expect(record).toMatchObject({
      state: 'degraded',
      versionRecognized: true,
      versionCompatible: false,
      runnable: null,
    });
  });

  it('records timeout diagnostics instead of claiming a version', async () => {
    const directory = await createTemporaryDirectory();
    const fixture = path.join(directory, 'slow-version.mjs');
    await writeFile(
      fixture,
      'setTimeout(() => { console.log("9.9.9"); }, 5000);\n',
    );

    const startedAt = Date.now();
    const record = await probeEnvironmentTool(
      descriptor({
        commands: [],
        extraPaths: [process.execPath],
        versionArgs: [fixture],
        timeoutMs: 100,
      }),
      { env: { ...process.env } },
    );

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(record.executable).toBe(false);
    expect(record.version).toBeNull();
    expect(record.diagnostics.join(' ')).toMatch(/timed out/i);
  });

  it.runIf(process.platform === 'win32')(
    'terminates descendant processes when a command wrapper times out',
    async () => {
      const directory = await createTemporaryDirectory();
      const pidFile = path.join(directory, 'child.pid');
      const fixture = path.join(directory, 'slow-wrapper.mjs');
      const wrapper = path.join(directory, 'fixture-runtime.cmd');
      await writeFile(
        fixture,
        [
          'import { writeFileSync } from "node:fs";',
          'writeFileSync(process.env.MADH_CHILD_PID_FILE, String(process.pid));',
          'setTimeout(() => process.exit(0), 30000);',
          '',
        ].join('\n'),
      );
      await writeFile(
        wrapper,
        `@echo off\r\n"${process.execPath}" "${fixture}"\r\n`,
      );

      let childPid: number | null = null;
      try {
        const record = await probeEnvironmentTool(
          descriptor({
            commands: [],
            extraPaths: [wrapper],
            versionArgs: [],
            timeoutMs: 1_000,
          }),
          {
            env: {
              ...process.env,
              MADH_CHILD_PID_FILE: pidFile,
            },
          },
        );
        expect(record.diagnostics.join(' ')).toMatch(/timed out/i);

        const deadline = Date.now() + 2_000;
        while (childPid === null && Date.now() < deadline) {
          try {
            childPid = Number(await readFile(pidFile, 'utf8'));
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }
        expect(childPid).toBeTypeOf('number');
        expect(Number.isInteger(childPid) && childPid! > 0).toBe(true);

        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(() => process.kill(childPid!, 0)).toThrow();
      } finally {
        if (childPid !== null && childPid > 0) {
          try {
            execFileSync(
              'taskkill.exe',
              ['/PID', String(childPid), '/T', '/F'],
              { stdio: 'ignore', windowsHide: true },
            );
          } catch {
            // The process may already be gone.
          }
        }
      }
    },
  );

  it('recognizes UTF-16LE output from Windows tools', async () => {
    const directory = await createTemporaryDirectory();
    const fixture = path.join(directory, 'utf16-version.mjs');
    await writeFile(
      fixture,
      'process.stdout.write(Buffer.from("fixture 2.4.6\\n", "utf16le"));\n',
    );

    const record = await probeEnvironmentTool(
      descriptor({
        commands: [],
        extraPaths: [process.execPath],
        versionArgs: [fixture],
        versionPattern: 'fixture (\\d+\\.\\d+\\.\\d+)',
      }),
      { env: process.env },
    );

    expect(record).toMatchObject({
      executable: true,
      version: '2.4.6',
    });
  });
});
