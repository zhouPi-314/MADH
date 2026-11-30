import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  process.exit(0);
}

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const project = path.join(
  repositoryRoot,
  'tools',
  'windows-sandbox-runner',
  'MadhSandboxRunner.csproj',
);
const output = path.join(repositoryRoot, 'artifacts', 'sandbox');
const localDotnet = path.join(
  repositoryRoot,
  '.tools',
  'dotnet',
  'dotnet.exe',
);
const dotnet = existsSync(localDotnet) ? localDotnet : 'dotnet';
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const result = spawnSync(
  dotnet,
  [
    'publish',
    project,
    '-c',
    'Release',
    '--no-restore',
    '-o',
    output,
  ],
  {
    cwd: repositoryRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: process.env,
  },
);

if (result.status !== 0) {
  const restore = spawnSync(
    dotnet,
    ['restore', project],
    {
      cwd: repositoryRoot,
      stdio: 'inherit',
      windowsHide: true,
      env: process.env,
    },
  );
  if (restore.status !== 0) {
    throw new Error(
      `sandbox runner restore failed: ${String(restore.status)}`,
    );
  }
  const retry = spawnSync(
      dotnet,
    [
      'publish',
      project,
      '-c',
      'Release',
      '--no-restore',
      '-o',
      output,
    ],
    {
      cwd: repositoryRoot,
      stdio: 'inherit',
      windowsHide: true,
      env: process.env,
    },
  );
  if (retry.status !== 0) {
    throw new Error(
      `sandbox runner publish failed: ${String(retry.status)}`,
    );
  }
}

const executable = path.join(output, 'MadhSandboxRunner.exe');
if (!existsSync(executable)) {
  throw new Error(`sandbox runner executable was not produced: ${executable}`);
}
process.stdout.write(`${JSON.stringify({ status: 'ok', executable })}\n`);
