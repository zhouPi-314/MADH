import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
);
const runnerPath = path.join(
  repositoryRoot,
  'artifacts',
  'sandbox',
  'MadhSandboxRunner.exe',
);
const commandShell = process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe';
const temporaryDirectories: string[] = [];

interface SandboxResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runSandbox(input: {
  workspace: string;
  access: 'read' | 'write';
  network: 'allow' | 'deny';
  executable: string;
  args: string[];
  instruction?: string;
  readOnlyPaths?: string[];
  readWritePaths?: string[];
}): Promise<SandboxResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(runnerPath, [], {
      cwd: input.workspace,
      env: {
        ...process.env,
        MADH_SANDBOX_IDENTITY: `madh.test.${Date.now()}.${Math.random()
          .toString(16)
          .slice(2)}`,
        MADH_SANDBOX_WORKSPACE: input.workspace,
        MADH_SANDBOX_ACCESS: input.access,
        MADH_SANDBOX_NETWORK: input.network,
        MADH_SANDBOX_CWD: input.workspace,
        MADH_SANDBOX_TIMEOUT_MS: '5000',
        MADH_SANDBOX_EXECUTABLE: input.executable,
        MADH_SANDBOX_ARGS_JSON: JSON.stringify(input.args),
        MADH_SANDBOX_READ_ONLY_PATHS_JSON: JSON.stringify(
          input.readOnlyPaths ?? [],
        ),
        MADH_SANDBOX_READ_WRITE_PATHS_JSON: JSON.stringify(
          input.readWritePaths ?? [],
        ),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input.instruction ?? '');
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('Windows AppContainer sandbox runner', () => {
  it.skipIf(process.platform !== 'win32')(
    'allows workspace writes while denying writes outside the workspace',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'madh-sandbox-fs-'));
      temporaryDirectories.push(directory);
      const workspace = path.join(directory, 'workspace');
      const outsideFile = path.join(directory, 'outside.txt');
      await import('node:fs/promises').then(({ mkdir }) =>
        mkdir(workspace),
      );

      const allowed = await runSandbox({
        workspace,
        access: 'write',
        network: 'deny',
        executable: commandShell,
        args: ['/d', '/s', '/c', 'echo allowed>inside.txt'],
      });
      expect(allowed.code).toBe(0);
      expect((await readFile(path.join(workspace, 'inside.txt'), 'utf8')).trim()).toBe(
        'allowed',
      );

      const denied = await runSandbox({
        workspace,
        access: 'write',
        network: 'deny',
        executable: commandShell,
        args: ['/d', '/s', '/c', `echo denied>"${outsideFile}"`],
      });
      expect(denied.code).not.toBe(0);
      await expect(readFile(outsideFile, 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    },
  );

  it.skipIf(process.platform !== 'win32')(
    'grants descriptor read-only paths without allowing writes',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'madh-sandbox-extra-'));
      temporaryDirectories.push(directory);
      const workspace = path.join(directory, 'workspace');
      const config = path.join(directory, 'agent-config');
      await import('node:fs/promises').then(({ mkdir }) =>
        Promise.all([mkdir(workspace), mkdir(config)]),
      );
      await writeFile(path.join(config, 'secret.txt'), 'readable');

      const read = await runSandbox({
        workspace,
        access: 'read',
        network: 'deny',
        executable: commandShell,
        args: [
          '/d',
          '/s',
          '/c',
          `type ${path.join(config, 'secret.txt')}`,
        ],
        readOnlyPaths: [config],
      });
      expect(read.code).toBe(0);
      expect(read.stdout).toContain('readable');

      const write = await runSandbox({
        workspace,
        access: 'read',
        network: 'deny',
        executable: commandShell,
        args: [
          '/d',
          '/s',
          '/c',
          `echo changed>"${path.join(config, 'secret.txt')}"`,
        ],
        readOnlyPaths: [config],
      });
      expect(write.code).not.toBe(0);
      expect(await readFile(path.join(config, 'secret.txt'), 'utf8')).toBe(
        'readable',
      );
    },
  );

  it.skipIf(process.platform !== 'win32')(
    'denies workspace writes in read-only mode',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'madh-sandbox-ro-'));
      temporaryDirectories.push(directory);
      const workspace = path.join(directory, 'workspace');
      await import('node:fs/promises').then(({ mkdir }) =>
        mkdir(workspace),
      );
      await writeFile(path.join(workspace, 'inside.txt'), 'original');

      const result = await runSandbox({
        workspace,
        access: 'read',
        network: 'deny',
        executable: commandShell,
        args: ['/d', '/s', '/c', 'echo changed>inside.txt'],
      });

      expect(result.code).not.toBe(0);
      expect(await readFile(path.join(workspace, 'inside.txt'), 'utf8')).toBe(
        'original',
      );
    },
  );

  it.skipIf(process.platform !== 'win32')(
    'denies outbound network access when network permission is absent',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'madh-sandbox-net-'));
      temporaryDirectories.push(directory);
      const workspace = path.join(directory, 'workspace');
      await import('node:fs/promises').then(({ mkdir }) =>
        mkdir(workspace),
      );
      const server = createServer((_request, response) => {
        response.end('unreachable');
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('test server did not expose a TCP port');
      }

      try {
        const result = await runSandbox({
          workspace,
          access: 'read',
          network: 'deny',
          executable: commandShell,
          args: [
            '/d',
            '/s',
            '/c',
            `curl.exe --silent --show-error --max-time 2 http://127.0.0.1:${address.port}`,
          ],
        });

        expect(result.code).not.toBe(0);
        expect(result.stderr).not.toContain('unreachable');
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );
});
