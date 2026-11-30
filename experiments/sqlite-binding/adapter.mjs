import { createRequire } from 'node:module';

const require = createRequire(
  new URL('../../services/core/package.json', import.meta.url),
);
const BetterSqlite3 = require('better-sqlite3');

export function openDatabase(databasePath) {
  return new BetterSqlite3(databasePath);
}
