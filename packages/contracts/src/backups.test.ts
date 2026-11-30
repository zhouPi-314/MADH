import { describe, expect, it } from 'vitest';

import {
  BackupManifestSchema,
  BackupRestoreResultSchema,
} from './backups.js';

const at = '2026-11-29T10:00:00.000Z';

describe('BackupManifestSchema', () => {
  it('accepts a verified database and plugin-data snapshot', () => {
    expect(
      BackupManifestSchema.parse({
        schemaVersion: '1.0',
        id: 'backup.one',
        createdAt: at,
        databaseDigest:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        databaseBytes: 4096,
        pluginDataIncluded: true,
        integrity: 'verified',
      }),
    ).toMatchObject({
      id: 'backup.one',
      integrity: 'verified',
    });
  });

  it('rejects a backup with a malformed database digest', () => {
    expect(() =>
      BackupManifestSchema.parse({
        schemaVersion: '1.0',
        id: 'backup.one',
        createdAt: at,
        databaseDigest: 'not-a-digest',
        databaseBytes: 4096,
        pluginDataIncluded: false,
        integrity: 'verified',
      }),
    ).toThrow(/digest/i);
  });
});

describe('BackupRestoreResultSchema', () => {
  it('requires a restart for an active-data-root restore', () => {
    expect(
      BackupRestoreResultSchema.parse({
        backupId: 'backup.one',
        status: 'pending_restart',
        requiresRestart: true,
      }),
    ).toMatchObject({
      status: 'pending_restart',
      requiresRestart: true,
    });
  });
});
