import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import { createResourceHistoryStore } from './history.js';
import { snapshotResources } from './provider.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('ResourceHistoryStore', () => {
  it('retains only the configured number of newest snapshots', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'madh-resource-'));
    directories.push(directory);
    const database = openDatabase(directory);
    const store = createResourceHistoryStore(database, 2);
    for (let index = 0; index < 3; index += 1) {
      store.record(
        snapshotResources({
          now: () => new Date(`2026-11-28T09:0${index}:00.000Z`),
          totalMemoryBytes: 16 * 1024 ** 3,
          freeMemoryBytes: (8 - index) * 1024 ** 3,
          processRssBytes: 100 * 1024 ** 2,
          logicalCores: 16,
          loadAverage: [2, 2, 2],
        }),
      );
    }
    expect(store.count()).toBe(2);
    expect(store.listRecent(2).map((item) => item.capturedAt)).toEqual([
      '2026-11-28T09:02:00.000Z',
      '2026-11-28T09:01:00.000Z',
    ]);
    database.close();
  });
});
