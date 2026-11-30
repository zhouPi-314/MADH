import { z } from 'zod';

const Id = z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+$/u);
const Timestamp = z.string().datetime({ offset: true });
const Digest = z.string().regex(/^[a-f0-9]{64}$/u, 'digest must be sha256 hex');

export const BackupManifestSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    id: Id,
    createdAt: Timestamp,
    databaseDigest: Digest,
    databaseBytes: z.number().int().nonnegative(),
    pluginDataIncluded: z.boolean(),
    integrity: z.literal('verified'),
  })
  .strict();

export const BackupRestoreResultSchema = z
  .object({
    backupId: Id,
    status: z.literal('pending_restart'),
    requiresRestart: z.literal(true),
  })
  .strict();

export type BackupManifest = z.infer<typeof BackupManifestSchema>;
export type BackupRestoreResult = z.infer<
  typeof BackupRestoreResultSchema
>;
