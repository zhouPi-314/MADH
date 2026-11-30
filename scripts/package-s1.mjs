import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const release = process.argv.includes('--release');
const packagingRoot = path.join(repositoryRoot, '.cache', 'packaging');
const coreRuntime = path.join(packagingRoot, 'core-runtime');
const desktopDirectory = path.join(repositoryRoot, 'apps', 'desktop');
const executable = path.join(
  repositoryRoot,
  'artifacts',
  'package',
  'win-unpacked',
  'MADH.exe',
);

if (!coreRuntime.startsWith(`${packagingRoot}${path.sep}`)) {
  throw new Error('unsafe core runtime staging path');
}

await mkdir(packagingRoot, { recursive: true });
await rm(coreRuntime, { recursive: true, force: true });

function findPnpmCommand() {
  if (process.platform !== 'win32') {
    return 'pnpm';
  }

  const resolved = spawnSync('where.exe', ['pnpm.ps1'], {
    encoding: 'utf8',
  });
  const command = resolved.stdout?.split(/\r?\n/u).find(Boolean)?.trim();
  if (resolved.status !== 0 || !command) {
    throw new Error('pnpm.ps1 was not found on PATH');
  }
  return command;
}

const pnpmCommand = findPnpmCommand();
const pnpmPrefix =
  process.platform === 'win32'
    ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', pnpmCommand]
    : [];
const workspaceBuild = spawnSync(
  process.platform === 'win32' ? 'powershell.exe' : pnpmCommand,
  [...pnpmPrefix, 'build'],
  {
    cwd: repositoryRoot,
    stdio: 'inherit',
    env: process.env,
  },
);
if (workspaceBuild.status !== 0) {
  throw new Error(
    `workspace build failed: ${
      workspaceBuild.error?.message ?? `exit ${String(workspaceBuild.status)}`
    }`,
  );
}

const deploy = spawnSync(
  process.platform === 'win32' ? 'powershell.exe' : pnpmCommand,
  [...pnpmPrefix, '--filter', '@madh/core', 'deploy', '--prod', coreRuntime],
  {
    cwd: repositoryRoot,
    stdio: 'inherit',
    env: process.env,
  },
);
if (deploy.status !== 0) {
  throw new Error(
    `core deployment staging failed: ${
      deploy.error?.message ?? `exit ${String(deploy.status)}`
    }`,
  );
}

const hoistedInstall = spawnSync(
  process.platform === 'win32' ? 'powershell.exe' : pnpmCommand,
  [
    ...pnpmPrefix,
    'install',
    '--prod',
    '--node-linker=hoisted',
    '--frozen-lockfile',
    '--ignore-workspace',
  ],
  {
    cwd: coreRuntime,
    stdio: 'inherit',
    env: { ...process.env, CI: 'true' },
  },
);
if (hoistedInstall.status !== 0) {
  throw new Error(
    `core runtime hoisted install failed: ${
      hoistedInstall.error?.message ??
      `exit ${String(hoistedInstall.status)}`
    }`,
  );
}

const dependencyCheck = spawnSync(
  process.execPath,
  [
    '--input-type=module',
    '--eval',
    'await import("@fastify/static"); await import("glob"); await import("fastify"); await import("better-sqlite3");',
  ],
  {
    cwd: coreRuntime,
    stdio: 'inherit',
    env: process.env,
  },
);
if (dependencyCheck.status !== 0) {
  throw new Error('staged core runtime failed dependency loading');
}

const build = spawnSync(
  process.platform === 'win32' ? 'powershell.exe' : pnpmCommand,
  [
    ...pnpmPrefix,
    '--filter',
    '@madh/desktop',
    'exec',
    'electron-builder',
    ...(release ? [] : ['--dir']),
  ],
  {
    cwd: desktopDirectory,
    stdio: 'inherit',
    env: {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      ELECTRON_BUILDER_CACHE: path.join(
        repositoryRoot,
        '.cache',
        'electron-builder',
      ),
      ELECTRON_CACHE: path.join(repositoryRoot, '.cache', 'electron'),
      ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/',
    },
  },
);
if (build.status !== 0) {
  throw new Error(
    `electron-builder packaging probe failed: ${
      build.error?.message ?? `exit ${String(build.status)}`
    }`,
  );
}

if (!existsSync(executable)) {
  throw new Error(`packaged executable not found: ${executable}`);
}

const installer = release
  ? readdirSync(path.join(repositoryRoot, 'artifacts', 'package'))
      .filter((name) => /^MADH Setup .*\.exe$/u.test(name))
      .map((name) =>
        path.join(repositoryRoot, 'artifacts', 'package', name),
      )
      .sort()[0]
  : null;

if (release && (!installer || !existsSync(installer))) {
  throw new Error('release installer was not produced');
}

process.stdout.write(
  `${JSON.stringify({
    status: 'ok',
    executable,
    coreRuntime,
    ...(installer ? { installer } : {}),
  })}\n`,
);
