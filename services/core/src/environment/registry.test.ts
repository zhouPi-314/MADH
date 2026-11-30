import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EnvironmentToolRecord } from '@madh/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import { createEnvironmentRegistryStore } from './registry.js';

const temporaryDirectories: string[] = [];
const observedAt = '2026-11-27T14:40:00.000Z';

async function createDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-env-registry-'));
  temporaryDirectories.push(directory);
  return directory;
}

function record(
  id = 'runtime.node',
  capabilityId = 'node.runtime',
): EnvironmentToolRecord {
  return {
    id,
    displayName: id,
    category: 'runtime',
    state: 'ready',
    installed: true,
    executable: true,
    versionRecognized: true,
    versionCompatible: null,
    runnable: true,
    selectedPath: `C:\\tools\\${id}.exe`,
    source: 'path',
    version: '24.16.0',
    architecture: 'x64',
    versionArgs: ['--version'],
    pathCandidates: [
      {
        path: `C:\\tools\\${id}.exe`,
        source: 'path',
        order: 0,
        executable: true,
        version: '24.16.0',
        error: null,
      },
    ],
    pathConflict: false,
    diagnostics: [],
    evidence: [
      {
        kind: 'process',
        source: id,
        summary: 'Version probe succeeded',
        observedAt,
      },
    ],
    capabilities: [
      {
        id: capabilityId,
        name: capabilityId,
        supported: true,
        evidence: 'Version and smoke probes succeeded',
      },
    ],
    detectedAt: observedAt,
    durationMs: 12,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('EnvironmentRegistryStore', () => {
  it('replaces stale tool rows and persists the latest snapshot', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createEnvironmentRegistryStore(database);

    store.replace([record('runtime.node'), record('runtime.python', 'python.runtime')]);
    const snapshot = store.replace([record('runtime.node')]);

    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]).toMatchObject({ id: 'runtime.node' });
    expect(snapshot.lastDetectedAt).toBe(observedAt);
    expect(store.get('runtime.python')).toBeNull();
    expect(store.get('runtime.node')).toMatchObject({
      executable: true,
      runnable: true,
    });
    store.close();
  });

  it('projects planner capabilities with their supporting tool IDs', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createEnvironmentRegistryStore(database);

    store.replace([record()]);

    expect(store.capabilities()).toEqual([
      {
        id: 'node.runtime',
        name: 'node.runtime',
        supported: true,
        evidence: ['runtime.node'],
      },
    ]);
    store.close();
  });

  it('restores records after reopening the database', async () => {
    const directory = await createDirectory();
    const firstDatabase = openDatabase(directory);
    const firstStore = createEnvironmentRegistryStore(firstDatabase);
    firstStore.replace([record()]);
    firstStore.close();

    const secondDatabase = openDatabase(directory);
    const secondStore = createEnvironmentRegistryStore(secondDatabase);
    expect(secondStore.list()).toHaveLength(1);
    expect(secondStore.lastDetectedAt()).toBe(observedAt);
    secondStore.close();
  });
});
