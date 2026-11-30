import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import { createEventStore } from '../persistence/event-store.js';
import {
  applyPendingRestore,
  createBackupService,
  restoreBackupToDirectory,
} from './service.js';

const temporaryDirectories: string[] = [];
const at = '2026-11-29T11:00:00.000Z';

async function createDirectory(name: string): Promise<string> {
  const directory = await mkdtemp(
    path.join(tmpdir(), `madh-${name}-`),
  );
  temporaryDirectories.push(directory);
  return directory;
}

function eventInput(message: string) {
  return {
    eventType: 'diagnostic.ping',
    schemaVersion: '1.0' as const,
    timestamp: at,
    correlationId: 'backup-test',
    causationId: null,
    taskId: null,
    agentInstanceId: null,
    roleId: null,
    source: 'test',
    severity: 'info' as const,
    payload: { message },
    traceContext: {},
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('BackupService', () => {
  it('creates verified database and plugin-data snapshots', async () => {
    const dataDirectory = await createDirectory('backup-source');
    const database = openDatabase(dataDirectory);
    const eventStore = createEventStore(database);
    eventStore.append(eventInput('before backup'));
    await mkdir(path.join(dataDirectory, 'plugins', 'data', 'plugin.one'), {
      recursive: true,
    });
    await writeFile(
      path.join(
        dataDirectory,
        'plugins',
        'data',
        'plugin.one',
        'state.json',
      ),
      '{"ok":true}\n',
    );
    const service = createBackupService({
      database,
      dataDirectory,
      now: () => new Date(at),
      idFactory: () => 'backup.one',
    });

    const manifest = await service.create();
    expect(manifest).toMatchObject({
      id: 'backup.one',
      integrity: 'verified',
      pluginDataIncluded: true,
    });
    expect(service.list()).toHaveLength(1);
    await expect(service.verify('backup.one')).resolves.toEqual(manifest);
    database.close();
  });

  it('restores a snapshot to a fresh data directory', async () => {
    const sourceDirectory = await createDirectory('restore-source');
    const sourceDatabase = openDatabase(sourceDirectory);
    const sourceEvents = createEventStore(sourceDatabase);
    sourceEvents.append(eventInput('restored event'));
    await mkdir(
      path.join(sourceDirectory, 'plugins', 'data', 'plugin.one'),
      { recursive: true },
    );
    await writeFile(
      path.join(
        sourceDirectory,
        'plugins',
        'data',
        'plugin.one',
        'state.json',
      ),
      '{"ok":true}\n',
    );
    const service = createBackupService({
      database: sourceDatabase,
      dataDirectory: sourceDirectory,
      now: () => new Date(at),
      idFactory: () => 'backup.one',
    });
    await service.create();
    sourceDatabase.close();

    const targetDirectory = await createDirectory('restore-target');
    await restoreBackupToDirectory(
      sourceDirectory,
      'backup.one',
      targetDirectory,
    );
    const restoredDatabase = openDatabase(targetDirectory);
    try {
      const restoredEvents = createEventStore(restoredDatabase);
      expect(
        restoredEvents
          .listAfter(0, 10)
          .map((event) => event.payload),
      ).toContainEqual({ message: 'restored event' });
      const pluginState = JSON.parse(
        await readFile(
          path.join(
            targetDirectory,
            'plugins',
            'data',
            'plugin.one',
            'state.json',
          ),
          'utf8',
        ),
      );
      expect(pluginState).toEqual({ ok: true });
    } finally {
      restoredDatabase.close();
    }
  });

  it('applies a requested restore on the next startup boundary', async () => {
    const dataDirectory = await createDirectory('pending-restore');
    const database = openDatabase(dataDirectory);
    const eventStore = createEventStore(database);
    eventStore.append(eventInput('pending restore event'));
    const service = createBackupService({
      database,
      dataDirectory,
      now: () => new Date(at),
      idFactory: () => 'backup.one',
    });
    await service.create();
    await service.requestRestore('backup.one');
    eventStore.append(eventInput('post-backup event'));
    database.close();

    await applyPendingRestore(dataDirectory);
    const restoredDatabase = openDatabase(dataDirectory);
    const restoredEvents = createEventStore(restoredDatabase);
    expect(
      restoredEvents.listAfter(0, 10).map((event) => event.payload),
    ).toEqual([{ message: 'pending restore event' }]);
    restoredDatabase.close();
  });
});
