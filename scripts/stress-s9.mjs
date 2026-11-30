import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { openDatabase } from '../services/core/dist/persistence/database.js';
import { createEventStore } from '../services/core/dist/persistence/event-store.js';
import {
  createBackupService,
  restoreBackupToDirectory,
} from '../services/core/dist/backup/service.js';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const artifactDirectory = path.join(repositoryRoot, 'artifacts');
const dataDirectory = await mkdtemp(
  path.join(repositoryRoot, '.cache', 's9-stress-'),
);
const restoredDirectory = await mkdtemp(
  path.join(tmpdir(), 'madh-s9-restored-'),
);
const eventCount = 2_000;
const at = new Date().toISOString();

await mkdir(artifactDirectory, { recursive: true });
const database = openDatabase(dataDirectory);
const eventStore = createEventStore(database);

try {
  const startedAt = performance.now();
  for (let index = 0; index < eventCount; index += 1) {
    eventStore.append({
      eventType: 'diagnostic.ping',
      schemaVersion: '1.0',
      timestamp: at,
      correlationId: `stress-${index}`,
      causationId: null,
      taskId: null,
      agentInstanceId: null,
      roleId: null,
      source: 's9-stress',
      severity: 'info',
      payload: { index, text: 'bounded local event' },
      traceContext: {},
    });
  }
  const appendDurationMs = performance.now() - startedAt;

  const replayStarted = performance.now();
  let cursor = 0;
  let replayed = 0;
  while (replayed < eventCount) {
    const page = eventStore.listAfter(cursor, 500);
    if (page.length === 0) break;
    replayed += page.length;
    cursor = page.at(-1)?.eventId ?? cursor;
  }
  const replayDurationMs = performance.now() - replayStarted;

  await mkdir(
    path.join(dataDirectory, 'plugins', 'data', 'plugin.stress'),
    { recursive: true },
  );
  await writeFile(
    path.join(
      dataDirectory,
      'plugins',
      'data',
      'plugin.stress',
      'state.json',
    ),
    '{"stress":true}\n',
  );

  const backupStarted = performance.now();
  const backupService = createBackupService({
    database,
    dataDirectory,
    idFactory: () => 'backup.stress',
    now: () => new Date(at),
  });
  const backup = await backupService.create();
  const verified = await backupService.verify(backup.id);
  const backupDurationMs = performance.now() - backupStarted;

  database.close();
  const restoreStarted = performance.now();
  await restoreBackupToDirectory(
    dataDirectory,
    backup.id,
    restoredDirectory,
  );
  const restoreDurationMs = performance.now() - restoreStarted;

  const restoredDatabase = openDatabase(restoredDirectory);
  let restoredEventCount = 0;
  try {
    restoredEventCount = createEventStore(restoredDatabase).latestId();
  } finally {
    restoredDatabase.close();
  }
  const pluginState = JSON.parse(
    await readFile(
      path.join(
        restoredDirectory,
        'plugins',
        'data',
        'plugin.stress',
        'state.json',
      ),
      'utf8',
    ),
  );

  const result = {
    status:
      verified.integrity === 'verified' &&
      replayed === eventCount &&
      restoredEventCount === eventCount &&
      pluginState.stress === true
        ? 'pass'
        : 'fail',
    eventCount,
    appendDurationMs: Number(appendDurationMs.toFixed(2)),
    replayDurationMs: Number(replayDurationMs.toFixed(2)),
    backupDurationMs: Number(backupDurationMs.toFixed(2)),
    restoreDurationMs: Number(restoreDurationMs.toFixed(2)),
    replayed,
    restoredEventCount,
    databaseBytes: backup.databaseBytes,
    pluginDataIncluded: backup.pluginDataIncluded,
    processRssBytes: process.memoryUsage().rss,
    generatedAt: new Date().toISOString(),
  };
  await writeFile(
    path.join(artifactDirectory, 's9-stress.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
} finally {
  if (database.open) {
    database.close();
  }
  await rm(dataDirectory, { recursive: true, force: true });
  await rm(restoredDirectory, { recursive: true, force: true });
}
