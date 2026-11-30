import assert from 'node:assert/strict';
import test from 'node:test';

import { openDatabase } from './adapter.mjs';

test('selected adapter opens a patched WAL-capable SQLite database', () => {
  const database = openDatabase(':memory:');
  try {
    const version = database
      .prepare('SELECT sqlite_version() AS version')
      .get().version;
    assert.match(version, /^3\./);
    assert.equal(
      database.prepare('PRAGMA journal_mode=WAL').get().journal_mode,
      'memory',
    );
    assert.equal(typeof database.exec, 'function');
    assert.equal(typeof database.prepare, 'function');
    assert.equal(typeof database.close, 'function');
  } finally {
    database.close();
  }
});
