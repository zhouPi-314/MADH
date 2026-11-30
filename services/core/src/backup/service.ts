import { createHash, randomUUID } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import {
  access,
  cp,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import {
  BackupManifestSchema,
  BackupRestoreResultSchema,
  type BackupManifest,
  type BackupRestoreResult,
} from '@madh/contracts';
import Database from 'better-sqlite3';

import type { DatabaseHandle } from '../persistence/database.js';

interface PendingRestore {
  schemaVersion: '1.0';
  backupId: string;
  requestedAt: string;
}

export interface BackupService {
  create(): Promise<BackupManifest>;
  list(): BackupManifest[];
  verify(backupId: string): Promise<BackupManifest>;
  requestRestore(backupId: string): Promise<BackupRestoreResult>;
}

export interface BackupServiceOptions {
  database: DatabaseHandle;
  dataDirectory: string;
  now?: () => Date;
  idFactory?: () => string;
}

function backupIdIsValid(value: string): boolean {
  return /^backup\.[a-z0-9._-]{1,120}$/u.test(value);
}

function assertInside(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  if (
    resolved !== resolvedRoot &&
    !resolved.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new Error('Backup path escaped the configured data directory');
  }
  return resolved;
}

async function fileDigest(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

function backupDirectory(dataDirectory: string, backupId: string): string {
  if (!backupIdIsValid(backupId)) {
    throw new Error(`Invalid backup ID: ${backupId}`);
  }
  return assertInside(
    dataDirectory,
    path.join(dataDirectory, 'backups', backupId),
  );
}

async function readManifest(
  dataDirectory: string,
  backupId: string,
): Promise<BackupManifest> {
  const directory = backupDirectory(dataDirectory, backupId);
  return BackupManifestSchema.parse(
    JSON.parse(
      await readFile(path.join(directory, 'manifest.json'), 'utf8'),
    ),
  );
}

async function verifyBackup(
  dataDirectory: string,
  backupId: string,
): Promise<BackupManifest> {
  const manifest = await readManifest(dataDirectory, backupId);
  const directory = backupDirectory(dataDirectory, backupId);
  const databasePath = path.join(directory, 'madh.db');
  const fileStat = await stat(databasePath);
  if (fileStat.size !== manifest.databaseBytes) {
    throw new Error('Backup database size does not match its manifest');
  }
  if ((await fileDigest(databasePath)) !== manifest.databaseDigest) {
    throw new Error('Backup database digest does not match its manifest');
  }
  const verification = new Database(databasePath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    const row = verification
      .prepare('PRAGMA integrity_check')
      .get() as { integrity_check: string };
    if (row.integrity_check !== 'ok') {
      throw new Error(`SQLite integrity check failed: ${row.integrity_check}`);
    }
  } finally {
    verification.close();
  }
  return manifest;
}

export function createBackupService(
  options: BackupServiceOptions,
): BackupService {
  const now = options.now ?? (() => new Date());
  const idFactory =
    options.idFactory ?? (() => `backup.${randomUUID()}`);
  const backupsRoot = path.join(options.dataDirectory, 'backups');

  return {
    async create() {
      const backupId = idFactory();
      const finalDirectory = backupDirectory(
        options.dataDirectory,
        backupId,
      );
      const stagingDirectory = assertInside(
        backupsRoot,
        path.join(backupsRoot, '.staging', backupId),
      );
      await mkdir(stagingDirectory, { recursive: true });
      const databasePath = path.join(stagingDirectory, 'madh.db');
      await options.database.backup(databasePath);
      const databaseStat = await stat(databasePath);
      const pluginData = path.join(
        options.dataDirectory,
        'plugins',
        'data',
      );
      const pluginDataIncluded = existsSync(pluginData);
      if (pluginDataIncluded) {
        await cp(pluginData, path.join(stagingDirectory, 'plugin-data'), {
          recursive: true,
        });
      }
      const manifest = BackupManifestSchema.parse({
        schemaVersion: '1.0',
        id: backupId,
        createdAt: now().toISOString(),
        databaseDigest: await fileDigest(databasePath),
        databaseBytes: databaseStat.size,
        pluginDataIncluded,
        integrity: 'verified',
      });
      await writeFile(
        path.join(stagingDirectory, 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8',
      );
      await mkdir(path.dirname(finalDirectory), { recursive: true });
      try {
        await access(finalDirectory);
        throw new Error(`Backup already exists: ${backupId}`);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.startsWith('Backup already exists')
        ) {
          throw error;
        }
      }
      await rename(stagingDirectory, finalDirectory);
      return manifest;
    },

    list() {
      if (!existsSync(backupsRoot)) {
        return [];
      }
      return readdirSync(backupsRoot, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && backupIdIsValid(entry.name),
        )
        .map((entry) => {
          const manifestPath = path.join(
            backupsRoot,
            entry.name,
            'manifest.json',
          );
          if (!existsSync(manifestPath)) {
            return null;
          }
          try {
            return BackupManifestSchema.parse(
              JSON.parse(
                readFileSync(manifestPath, 'utf8'),
              ),
            );
          } catch {
            return null;
          }
        })
        .filter((item): item is BackupManifest => item !== null)
        .sort((left, right) =>
          right.createdAt.localeCompare(left.createdAt),
        );
    },

    verify: (backupId) =>
      verifyBackup(options.dataDirectory, backupId),

    async requestRestore(backupId) {
      await verifyBackup(options.dataDirectory, backupId);
      const pending: PendingRestore = {
        schemaVersion: '1.0',
        backupId,
        requestedAt: now().toISOString(),
      };
      const pendingPath = path.join(
        options.dataDirectory,
        'pending-restore.json',
      );
      const temporaryPath = `${pendingPath}.tmp`;
      await writeFile(
        temporaryPath,
        `${JSON.stringify(pending, null, 2)}\n`,
        'utf8',
      );
      await rename(temporaryPath, pendingPath);
      return BackupRestoreResultSchema.parse({
        backupId,
        status: 'pending_restart',
        requiresRestart: true,
      });
    },
  };
}

export async function restoreBackupToDirectory(
  dataDirectory: string,
  backupId: string,
  targetDirectory: string,
): Promise<BackupManifest> {
  const manifest = await verifyBackup(dataDirectory, backupId);
  const sourceDirectory = backupDirectory(dataDirectory, backupId);
  const targetDatabase = path.join(targetDirectory, 'madh.db');
  await mkdir(targetDirectory, { recursive: true });
  try {
    await access(targetDatabase);
    throw new Error(`Restore target already contains madh.db: ${targetDirectory}`);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith('Restore target already contains')
    ) {
      throw error;
    }
  }
  await cp(path.join(sourceDirectory, 'madh.db'), targetDatabase);
  if (manifest.pluginDataIncluded) {
    await cp(
      path.join(sourceDirectory, 'plugin-data'),
      path.join(targetDirectory, 'plugins', 'data'),
      { recursive: true },
    );
  }
  return manifest;
}

export async function applyPendingRestore(
  dataDirectory: string,
): Promise<BackupManifest | null> {
  const pendingPath = path.join(dataDirectory, 'pending-restore.json');
  if (!existsSync(pendingPath)) {
    return null;
  }
  const pending = JSON.parse(
    await readFile(pendingPath, 'utf8'),
  ) as PendingRestore;
  if (
    pending.schemaVersion !== '1.0' ||
    !backupIdIsValid(pending.backupId)
  ) {
    throw new Error('Pending restore marker is invalid');
  }
  const manifest = await verifyBackup(dataDirectory, pending.backupId);
  const sourceDirectory = backupDirectory(
    dataDirectory,
    pending.backupId,
  );
  const rollbackDirectory = backupDirectory(
    dataDirectory,
    `backup.pre-restore-${Date.now()}`,
  );
  await mkdir(rollbackDirectory, { recursive: true });
  const currentDatabase = path.join(dataDirectory, 'madh.db');
  if (existsSync(currentDatabase)) {
    for (const suffix of ['', '-wal', '-shm']) {
      const source = `${currentDatabase}${suffix}`;
      if (existsSync(source)) {
        await cp(source, path.join(rollbackDirectory, `madh.db${suffix}`));
      }
    }
  }
  const currentPluginData = path.join(dataDirectory, 'plugins', 'data');
  if (existsSync(currentPluginData)) {
    await cp(
      currentPluginData,
      path.join(rollbackDirectory, 'plugin-data'),
      { recursive: true },
    );
  }

  const replacement = path.join(dataDirectory, 'madh.db.restore-tmp');
  await cp(path.join(sourceDirectory, 'madh.db'), replacement);
  for (const suffix of ['-wal', '-shm']) {
    await rm(`${currentDatabase}${suffix}`, { force: true });
  }
  await rm(currentDatabase, { force: true });
  await rename(replacement, currentDatabase);
  await rm(currentPluginData, { recursive: true, force: true });
  if (manifest.pluginDataIncluded) {
    await cp(
      path.join(sourceDirectory, 'plugin-data'),
      currentPluginData,
      { recursive: true },
    );
  }
  await rm(pendingPath, { force: true });
  return manifest;
}
