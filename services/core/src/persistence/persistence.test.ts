import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { NewEvent } from '@madh/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createEventStore,
  LATEST_SCHEMA_VERSION,
  migrate,
  openDatabase,
} from './index.js';

const temporaryDirectories: string[] = [];

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-persistence-'));
  temporaryDirectories.push(directory);
  return directory;
}

function makeEvent(overrides: Partial<NewEvent> = {}): NewEvent {
  return {
    eventType: 'diagnostic.ping',
    schemaVersion: '1.0',
    timestamp: '2026-11-27T05:30:00.000Z',
    correlationId: 'corr-persistence',
    causationId: null,
    taskId: null,
    agentInstanceId: null,
    roleId: null,
    source: 'persistence-test',
    severity: 'info',
    payload: { message: 'hello' },
    traceContext: {},
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('database migration', () => {
  it('upgrades the schema exactly once and configures WAL durability', async () => {
    const directory = await createTemporaryDirectory();
    const database = openDatabase(directory);

    try {
      expect(database.prepare('PRAGMA journal_mode').get()).toEqual({
        journal_mode: 'wal',
      });
      expect(database.prepare('PRAGMA synchronous').get()).toEqual({
        synchronous: 2,
      });
      expect(migrate(database)).toEqual({ version: LATEST_SCHEMA_VERSION });
      expect(migrate(database)).toEqual({ version: LATEST_SCHEMA_VERSION });
      expect(
        database.prepare('SELECT version FROM schema_migrations').all(),
      ).toEqual([
        { version: 1 },
        { version: 2 },
        { version: 3 },
        { version: 4 },
        { version: 5 },
        { version: 6 },
        { version: 7 },
        { version: 8 },
        { version: 9 },
        { version: 10 },
        { version: 11 },
        { version: 12 },
      ]);
    } finally {
      database.close();
    }
  });
});

describe('EventStore', () => {
  it('assigns increasing IDs and returns ordered replay after a cursor', async () => {
    const directory = await createTemporaryDirectory();
    const database = openDatabase(directory);
    const store = createEventStore(database);

    try {
      const first = store.append(makeEvent({ correlationId: 'one' }));
      const second = store.append(makeEvent({ correlationId: 'two' }));
      const third = store.append(makeEvent({ correlationId: 'three' }));

      expect([first.eventId, second.eventId, third.eventId]).toEqual([1, 2, 3]);
      expect(store.listAfter(1, 10).map((event) => event.eventId)).toEqual([
        2, 3,
      ]);
      expect(store.listAfter(0, 2).map((event) => event.eventId)).toEqual([
        1, 2,
      ]);
      expect(store.latestId()).toBe(3);
    } finally {
      store.close();
    }
  });

  it('keeps a committed event after close and reopen', async () => {
    const directory = await createTemporaryDirectory();
    const firstDatabase = openDatabase(directory);
    const firstStore = createEventStore(firstDatabase);
    const appended = firstStore.append(makeEvent());
    firstStore.close();

    const reopenedDatabase = openDatabase(directory);
    const reopenedStore = createEventStore(reopenedDatabase);
    try {
      expect(reopenedStore.listAfter(0, 10)).toEqual([appended]);
    } finally {
      reopenedStore.close();
    }
  });

  it('rejects invalid data without consuming an event ID', async () => {
    const directory = await createTemporaryDirectory();
    const database = openDatabase(directory);
    const store = createEventStore(database);

    try {
      expect(() =>
        store.append(
          makeEvent({
            payload: { text: 'x'.repeat(65 * 1024) },
          }),
        ),
      ).toThrow();
      expect(store.latestId()).toBe(0);
      expect(store.listAfter(0, 10)).toEqual([]);
    } finally {
      store.close();
    }
  });
});
