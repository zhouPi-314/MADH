import { mkdirSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

export type DatabaseHandle = Database.Database;

const MINIMUM_SQLITE_VERSION = '3.51.3';

function compareVersions(left: string, right: string): number {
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

function assertSupportedSqlite(database: DatabaseHandle): void {
  const row = database
    .prepare('SELECT sqlite_version() AS version')
    .get() as { version: string };

  if (compareVersions(row.version, MINIMUM_SQLITE_VERSION) < 0) {
    throw new Error(
      `SQLite ${row.version} is unsupported; ${MINIMUM_SQLITE_VERSION} or newer is required`,
    );
  }
}

export function openDatabase(dataDirectory: string): DatabaseHandle {
  mkdirSync(dataDirectory, { recursive: true });
  const database = new Database(path.join(dataDirectory, 'madh.db'), {
    timeout: 5_000,
  });

  try {
    assertSupportedSqlite(database);
    database.pragma('journal_mode = WAL');
    database.pragma('foreign_keys = ON');
    database.pragma('synchronous = FULL');
    database.pragma('busy_timeout = 5000');
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
