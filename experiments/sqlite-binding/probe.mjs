import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { openDatabase } from './adapter.mjs';

const binding = process.argv[2];

function compareVersions(left, right) {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }

  return 0;
}

async function openBinding(databasePath) {
  if (binding === 'node:sqlite') {
    const { DatabaseSync } = await import('node:sqlite');
    return new DatabaseSync(databasePath);
  }

  if (binding === 'better-sqlite3') {
    return openDatabase(databasePath);
  }

  throw new Error('usage: probe.mjs <better-sqlite3|node:sqlite>');
}

const temporaryDirectory = await mkdtemp(
  path.join(tmpdir(), 'madh-sqlite-probe-'),
);
const databasePath = path.join(temporaryDirectory, 'probe.db');

try {
  let database = await openBinding(databasePath);
  const sqliteVersion = String(
    database.prepare('SELECT sqlite_version() AS version').get().version,
  );
  const journalMode = String(
    database.prepare('PRAGMA journal_mode=WAL').get().journal_mode,
  ).toLowerCase();

  assert.ok(compareVersions(sqliteVersion, '3.51.3') >= 0);
  assert.equal(journalMode, 'wal');

  database.exec(
    'CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL) STRICT',
  );
  database.exec('BEGIN IMMEDIATE');
  try {
    database.prepare('INSERT INTO probe (value) VALUES (?)').run('persisted');
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  database.close();

  database = await openBinding(databasePath);
  const readAfterReopen = database
    .prepare('SELECT value FROM probe WHERE id = 1')
    .get().value;
  assert.equal(readAfterReopen, 'persisted');
  database.close();

  process.stdout.write(
    `${JSON.stringify({
      binding,
      sqliteVersion,
      journalMode,
      readAfterReopen,
      node: process.versions.node,
      electron: process.versions.electron ?? null,
      modulesAbi: process.versions.modules,
    })}\n`,
  );
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
