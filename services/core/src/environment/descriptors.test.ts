import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadEnvironmentProbes } from './descriptors.js';
import { probeEnvironmentTool } from './probe.js';

const temporaryDirectories: string[] = [];

async function createDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-env-config-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('loadEnvironmentProbes', () => {
  it('uses the default catalog when no user descriptor file exists', async () => {
    const directory = await createDirectory();
    const descriptors = await loadEnvironmentProbes(
      path.join(directory, 'missing.json'),
    );

    expect(descriptors.map((item) => item.id)).toEqual(
      expect.arrayContaining(['runtime.node', 'runtime.python', 'vcs.git']),
    );
  });

  it('lets user descriptors replace built-ins by stable ID', async () => {
    const directory = await createDirectory();
    const descriptorPath = path.join(directory, 'environment.json');
    await writeFile(
      descriptorPath,
      JSON.stringify({
        version: '1.0',
        tools: [
          {
            id: 'runtime.node',
            displayName: 'Node.js custom',
            category: 'runtime',
            commands: ['node'],
            versionArgs: ['--version'],
            versionPattern: '^v(\\d+\\.\\d+\\.\\d+)$',
            minimumVersion: '24.0.0',
            provides: [{ id: 'web.node', name: 'Node web runtime' }],
          },
        ],
      }),
    );

    const descriptors = await loadEnvironmentProbes(descriptorPath);
    expect(
      descriptors.filter((item) => item.id === 'runtime.node'),
    ).toHaveLength(1);
    expect(descriptors.find((item) => item.id === 'runtime.node')).toMatchObject(
      {
        displayName: 'Node.js custom',
        minimumVersion: '24.0.0',
      },
    );
  });

  it('can run a custom-only catalog for isolated environments', async () => {
    const directory = await createDirectory();
    const descriptorPath = path.join(directory, 'environment.json');
    await writeFile(
      descriptorPath,
      JSON.stringify({
        version: '1.0',
        includeDefaults: false,
        tools: [
          {
            id: 'runtime.custom',
            displayName: 'Custom Runtime',
            category: 'runtime',
            commands: ['custom'],
            versionArgs: ['--version'],
          },
        ],
      }),
    );

    expect(
      (await loadEnvironmentProbes(descriptorPath)).map((item) => item.id),
    ).toEqual(['runtime.custom']);
  });

  it('recognizes localized WSL version output from the default descriptor', async () => {
    const directory = await createDirectory();
    const fixture = path.join(directory, 'wsl-version.mjs');
    await writeFile(
      fixture,
      'process.stdout.write(Buffer.from("WSL 版本: 3.0.5.0\\r\\n", "utf16le"));\n',
    );
    const descriptors = await loadEnvironmentProbes(
      path.join(directory, 'missing.json'),
    );
    const wsl = descriptors.find((item) => item.id === 'container.wsl');
    expect(wsl).toBeDefined();

    const record = await probeEnvironmentTool(
      {
        ...wsl!,
        commands: [],
        extraPaths: [process.execPath],
        versionArgs: [fixture],
      },
      { env: process.env },
    );

    expect(record).toMatchObject({
      executable: true,
      version: '3.0.5.0',
    });
  });

  it('uses runtime listing for .NET installs without an SDK version command', async () => {
    const descriptors = await loadEnvironmentProbes(
      path.join(tmpdir(), 'madh-missing-environment.json'),
    );
    expect(
      descriptors.find((item) => item.id === 'runtime.dotnet'),
    ).toMatchObject({
      versionArgs: ['--list-runtimes'],
      versionPattern:
        'Microsoft\\.NETCore\\.App\\s+(\\d+\\.\\d+\\.\\d+)',
    });
  });
});
