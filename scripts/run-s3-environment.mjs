import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const dataDirectory = path.join(
  process.env.MADH_USER_DATA_DIR ?? 'D:\\MADH_Data\\V1.0',
  'runtime',
);
const uiDirectory = path.join(repositoryRoot, 'apps', 'desktop', 'dist', 'ui');
const bootstrapToken = randomBytes(32).toString('base64url');

const service = spawn(
  process.execPath,
  [path.join(repositoryRoot, 'services', 'core', 'dist', 'main.js')],
  {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      MADH_DATA_DIR: dataDirectory,
      MADH_UI_DIR: uiDirectory,
      MADH_BOOTSTRAP_TOKEN: bootstrapToken,
      MADH_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  },
);

function waitForReady() {
  return new Promise((resolve, reject) => {
    let output = '';
    let errorOutput = '';
    const timer = setTimeout(() => {
      reject(new Error(`service startup timed out: ${errorOutput}`));
    }, 10_000);
    service.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      const newline = output.indexOf('\n');
      if (newline === -1) {
        return;
      }
      clearTimeout(timer);
      try {
        resolve(JSON.parse(output.slice(0, newline)));
      } catch (error) {
        reject(error);
      }
    });
    service.stderr.on('data', (chunk) => {
      errorOutput += chunk.toString('utf8');
    });
    service.once('exit', (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `service exited before ready: ${String(code)} ${errorOutput}`,
        ),
      );
    });
  });
}

let ready;
try {
  ready = await waitForReady();
  const origin = `http://127.0.0.1:${ready.port}`;
  const bootstrap = await fetch(
    `${origin}/bootstrap?token=${encodeURIComponent(bootstrapToken)}`,
    { redirect: 'manual' },
  );
  const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) {
    throw new Error('bootstrap did not issue a session');
  }

  const response = await fetch(`${origin}/api/v1/environment/discover`, {
    method: 'POST',
    headers: {
      cookie,
      origin,
      'content-type': 'application/json',
      'x-madh-request': '1',
    },
    body: '{}',
  });
  if (!response.ok) {
    throw new Error(
      `environment scan failed: ${response.status} ${await response.text()}`,
    );
  }

  const snapshot = await response.json();
  const artifactDirectory = path.join(repositoryRoot, 'artifacts');
  await mkdir(artifactDirectory, { recursive: true });
  await writeFile(
    path.join(artifactDirectory, 's3-environment.json'),
    `${JSON.stringify(snapshot, null, 2)}\n`,
  );
  process.stdout.write(
    `${JSON.stringify(
      {
        schemaVersion: snapshot.schemaVersion,
        lastDetectedAt: snapshot.lastDetectedAt,
        tools: snapshot.tools.length,
        ready: snapshot.tools.filter(
          (tool) => tool.state === 'ready',
        ).length,
        degraded: snapshot.tools.filter(
          (tool) => tool.state === 'degraded',
        ).length,
        missing: snapshot.tools.filter(
          (tool) => tool.state === 'missing',
        ).length,
        pathConflicts: snapshot.tools.filter(
          (tool) => tool.pathConflict,
        ).length,
        capabilities: snapshot.capabilities.length,
      },
      null,
      2,
    )}\n`,
  );
} finally {
  if (service.exitCode === null) {
    service.kill();
  }
}
