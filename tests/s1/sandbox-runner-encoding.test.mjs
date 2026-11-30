import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const runner = path.join(
  repositoryRoot,
  'artifacts',
  'sandbox',
  'MadhSandboxRunner.exe',
);

test(
  'sandbox runner normalizes Windows 936 child output to UTF-8',
  { skip: process.platform !== 'win32' },
  () => {
    const environment = {
      ...process.env,
      MADH_SANDBOX_MODE: 'native',
      MADH_SANDBOX_IDENTITY: `madh.agent.encoding-test.${process.pid}`,
      MADH_SANDBOX_WORKSPACE: repositoryRoot,
      MADH_SANDBOX_ACCESS: 'read',
      MADH_SANDBOX_NETWORK: 'deny',
      MADH_SANDBOX_CWD: repositoryRoot,
      MADH_SANDBOX_TIMEOUT_MS: '10000',
      MADH_SANDBOX_EXECUTABLE: path.join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32',
        'cmd.exe',
      ),
      MADH_SANDBOX_TOOL_ROOT: path.join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32',
      ),
      MADH_SANDBOX_ARGS_JSON: JSON.stringify([
        '/d',
        '/c',
        'chcp 936>nul & echo 纸鹤编码测试',
      ]),
      MADH_SANDBOX_READ_ONLY_PATHS_JSON: '[]',
      MADH_SANDBOX_READ_WRITE_PATHS_JSON: '[]',
    };

    const result = spawnSync(runner, [], {
      env: environment,
      input: '',
      encoding: 'buffer',
      windowsHide: true,
    });

    assert.equal(result.status, 0, result.stderr.toString('utf8'));
    assert.equal(result.stdout.toString('utf8').trim(), '纸鹤编码测试');
  },
);
