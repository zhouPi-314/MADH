import { spawn } from 'node:child_process';
import path from 'node:path';

import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';

const POWERSHELL = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

const PROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security;',
  '$inputText=[Console]::In.ReadToEnd().Trim();',
  '$bytes=[Convert]::FromBase64String($inputText);',
  '$entropy=[Text.Encoding]::UTF8.GetBytes("MADH-Credential-v1");',
  '$result=[Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser);',
  '[Convert]::ToBase64String($result)',
].join(' ');
const UNPROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security;',
  '$inputText=[Console]::In.ReadToEnd().Trim();',
  '$bytes=[Convert]::FromBase64String($inputText);',
  '$entropy=[Text.Encoding]::UTF8.GetBytes("MADH-Credential-v1");',
  '$result=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser);',
  '[Convert]::ToBase64String($result)',
].join(' ');

export interface SecureCredentialStore {
  set(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  delete(key: string): void;
  listKeys(): string[];
}

async function dpapi(
  value: string,
  script: string,
  encodeInput: boolean,
): Promise<string> {
  const invoke = () => new Promise<string>((resolve, reject) => {
    const child = spawn(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('DPAPI operation timed out'));
    }, 5_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`DPAPI operation failed: ${stderr.trim()}`));
        return;
      }
      resolve(stdout.replace(/\s+/gu, ''));
    });
    child.stdin.end(
      encodeInput ? Buffer.from(value, 'utf8').toString('base64') : value,
    );
  });
  try {
    return await invoke();
  } catch {
    return invoke();
  }
}

export function createSecureCredentialStore(
  database: DatabaseHandle,
): SecureCredentialStore {
  if (process.platform !== 'win32') {
    throw new Error('DPAPI credential storage requires Windows');
  }
  migrate(database);
  return {
    async set(key, value) {
      if (!/^[A-Za-z0-9._-]{1,128}$/u.test(key)) {
        throw new Error('credential key is invalid');
      }
      const encrypted = await dpapi(value, PROTECT_SCRIPT, true);
      if (!/^[A-Za-z0-9+/]+=*$/u.test(encrypted)) {
        throw new Error('DPAPI encryption did not return a valid payload');
      }
      const now = new Date().toISOString();
      database
        .prepare(
          `INSERT INTO secure_credentials (
             key, encrypted_value, created_at, updated_at
           ) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             encrypted_value = excluded.encrypted_value,
             updated_at = excluded.updated_at`,
        )
        .run(key, encrypted, now, now);
    },
    async get(key) {
      const row = database
        .prepare('SELECT encrypted_value FROM secure_credentials WHERE key = ?')
        .get(key) as { encrypted_value: string } | undefined;
      if (!row) return null;
      const base64 = await dpapi(
        row.encrypted_value,
        UNPROTECT_SCRIPT,
        false,
      );
      return Buffer.from(base64, 'base64').toString('utf8');
    },
    delete(key) {
      database.prepare('DELETE FROM secure_credentials WHERE key = ?').run(key);
    },
    listKeys() {
      return (
        database
          .prepare('SELECT key FROM secure_credentials ORDER BY key')
          .all() as Array<{ key: string }>
      )
        .map((row) => row.key)
        .filter((key) => !key.startsWith('madh.internal.'));
    },
  };
}
