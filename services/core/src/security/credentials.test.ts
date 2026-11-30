import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import { createSecureCredentialStore } from './credentials.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('SecureCredentialStore', () => {
  it.runIf(process.platform === 'win32')(
    'round-trips a secret without storing plaintext',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'madh-secret-'));
      directories.push(directory);
      const database = openDatabase(directory);
      const store = createSecureCredentialStore(database);
      await store.set('agent.codex', 'top-secret-value');
      const row = database
        .prepare(
          'SELECT encrypted_value FROM secure_credentials WHERE key = ?',
        )
        .get('agent.codex') as { encrypted_value: string };
      expect(row.encrypted_value).not.toContain('top-secret-value');
      await expect(store.get('agent.codex')).resolves.toBe('top-secret-value');
      expect(store.listKeys()).toEqual(['agent.codex']);
      store.delete('agent.codex');
      expect(store.listKeys()).toEqual([]);
      database.close();
    },
  );
});
