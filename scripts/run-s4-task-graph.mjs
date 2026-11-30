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

  async function request(urlPath, method = 'GET', body) {
    const response = await fetch(`${origin}${urlPath}`, {
      method,
      headers: {
        cookie,
        origin,
        'content-type': 'application/json',
        'x-madh-request': '1',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(
        `${method} ${urlPath} failed with ${response.status}`,
      );
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  const project = await request('/api/v1/projects', 'POST', {
    name: `S4 evidence ${new Date().toISOString()}`,
    description: 'Real authenticated S4 task graph evidence',
    workspaceRoot: repositoryRoot,
  });
  const prerequisite = await request(
    `/api/v1/projects/${project.id}/tasks`,
    'POST',
    {
      title: 'Persist task graph',
      priority: 'high',
      weight: 5,
      acceptanceGates: [
        {
          id: 'gate.s4.real',
          name: 'Real API verification',
          kind: 'test',
          status: 'pending',
          evidence: null,
        },
      ],
    },
  );
  const dependent = await request(
    `/api/v1/projects/${project.id}/tasks`,
    'POST',
    {
      title: 'Schedule ready work',
      priority: 'critical',
      weight: 8,
      acceptanceGates: [
        {
          id: 'gate.s4.schedule',
          name: 'Planner review',
          kind: 'review',
          status: 'pending',
          evidence: null,
        },
      ],
    },
  );
  await request(
    `/api/v1/projects/${project.id}/tasks/${dependent.id}/dependencies`,
    'PUT',
    { dependsOnTaskIds: [prerequisite.id] },
  );

  let cycleRejection;
  try {
    await request(
      `/api/v1/projects/${project.id}/tasks/${prerequisite.id}/dependencies`,
      'PUT',
      { dependsOnTaskIds: [dependent.id] },
    );
    cycleRejection = { status: 'unexpected_success' };
  } catch (error) {
    cycleRejection = {
      status: error.status ?? 'error',
      code: error.payload?.error?.code ?? 'unknown',
    };
  }

  for (const status of ['planned', 'ready', 'running', 'review']) {
    await request(
      `/api/v1/projects/${project.id}/tasks/${prerequisite.id}/transition`,
      'POST',
      { status },
    );
  }
  await request(
    `/api/v1/projects/${project.id}/tasks/${prerequisite.id}`,
    'PATCH',
    {
      completion: 1,
      reviewStatus: 'approved',
      acceptanceGates: [
        {
          id: 'gate.s4.real',
          name: 'Real API verification',
          kind: 'test',
          status: 'passed',
          evidence: 'scripts/run-s4-task-graph.mjs',
        },
      ],
    },
  );
  await request(
    `/api/v1/projects/${project.id}/tasks/${prerequisite.id}/transition`,
    'POST',
    { status: 'completed' },
  );
  for (const status of ['planned', 'ready']) {
    await request(
      `/api/v1/projects/${project.id}/tasks/${dependent.id}/transition`,
      'POST',
      { status },
    );
  }

  const snapshot = await request(
    `/api/v1/projects/${project.id}/snapshot`,
  );
  const artifact = {
    generatedAt: new Date().toISOString(),
    projectId: project.id,
    cycleRejection,
    progress: snapshot.progress,
    tasks: snapshot.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      weight: task.weight,
      completion: task.completion,
      dependencies: snapshot.dependencies
        .filter((dependency) => dependency.taskId === task.id)
        .map((dependency) => dependency.dependsOnTaskId),
    })),
    scheduledTasks: snapshot.scheduledTasks,
    invalidDependencies: snapshot.invalidDependencies,
  };

  const artifactDirectory = path.join(repositoryRoot, 'artifacts');
  await mkdir(artifactDirectory, { recursive: true });
  await writeFile(
    path.join(artifactDirectory, 's4-task-graph.json'),
    `${JSON.stringify(artifact, null, 2)}\n`,
  );
  process.stdout.write(`${JSON.stringify(artifact, null, 2)}\n`);
} finally {
  if (service.exitCode === null) {
    service.kill();
  }
}
