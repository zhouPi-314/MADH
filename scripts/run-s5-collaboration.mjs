import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDirectory = path.join(
  process.env.MADH_USER_DATA_DIR ?? 'D:\\MADH_Data\\V1.0',
  'runtime',
);
const token = randomBytes(32).toString('base64url');
const service = spawn(
  process.execPath,
  [path.join(root, 'services', 'core', 'dist', 'main.js')],
  {
    cwd: root,
    env: {
      ...process.env,
      MADH_DATA_DIR: dataDirectory,
      MADH_UI_DIR: path.join(root, 'apps', 'desktop', 'dist', 'ui'),
      MADH_BOOTSTRAP_TOKEN: token,
      MADH_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  },
);

function ready() {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('startup timeout')), 10_000);
    service.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      if (!output.includes('\n')) return;
      clearTimeout(timer);
      resolve(JSON.parse(output.slice(0, output.indexOf('\n'))));
    });
    service.once('exit', (code) =>
      reject(new Error(`service exited before ready: ${String(code)}`)),
    );
  });
}

try {
  const instance = await ready();
  const origin = `http://127.0.0.1:${instance.port}`;
  const auth = await fetch(
    `${origin}/bootstrap?token=${encodeURIComponent(token)}`,
    { redirect: 'manual' },
  );
  const cookie = auth.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('bootstrap did not issue a session');

  async function request(url, method = 'GET', body) {
    const response = await fetch(`${origin}${url}`, {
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
      const error = new Error(`${method} ${url}: ${response.status}`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  const project = await request('/api/v1/projects', 'POST', {
    name: `S5 collaboration ${new Date().toISOString()}`,
    description: 'Authenticated collaboration evidence',
    workspaceRoot: root,
  });
  const task = await request(`/api/v1/projects/${project.id}/tasks`, 'POST', {
    title: 'Collaborate on verification',
    priority: 'high',
    weight: 5,
    acceptanceGates: [
      {
        id: 'gate.s5',
        name: 'Collaboration verified',
        kind: 'manual',
        status: 'pending',
        evidence: null,
      },
    ],
  });
  for (const status of ['planned', 'ready', 'running']) {
    await request(
      `/api/v1/projects/${project.id}/tasks/${task.id}/transition`,
      'POST',
      { status },
    );
  }
  await request(`/api/v1/projects/${project.id}/messages`, 'POST', {
    content: 'Please review the running task.',
    taskId: task.id,
  });

  const agents = (await request('/api/v1/agents')).agents;
  let handoff = null;
  if (agents[0]) {
    handoff = await request(
      `/api/v1/projects/${project.id}/handoffs`,
      'POST',
      {
        taskId: task.id,
        toAgentId: agents[0].id,
        reason: 'Request specialist review.',
      },
    );
  }

  let pause;
  let resume = { status: 'not_attempted_without_active_executor' };
  try {
    pause = await request(
      `/api/v1/projects/${project.id}/interventions`,
      'POST',
      { taskId: task.id, action: 'pause', reason: 'Review the next step.' },
    );
    resume = await request(
      `/api/v1/projects/${project.id}/interventions`,
      'POST',
      { taskId: task.id, action: 'resume', reason: 'Continue execution.' },
    );
  } catch (error) {
    pause = {
      status: error.status ?? 'error',
      code: error.payload?.error?.code ?? 'unknown',
    };
  }

  let cancellation;
  try {
    await request(`/api/v1/projects/${project.id}/interventions`, 'POST', {
      taskId: task.id,
      action: 'cancel',
      reason: 'Verify unconfirmed cancellation handling.',
    });
    cancellation = { status: 'unexpected_success' };
  } catch (error) {
    cancellation = {
      status: error.status ?? 'error',
      code: error.payload?.error?.code ?? 'unknown',
    };
  }

  const snapshot = await request(
    `/api/v1/projects/${project.id}/collaboration`,
  );
  const result = {
    generatedAt: new Date().toISOString(),
    projectId: project.id,
    taskId: task.id,
    agentCount: snapshot.agents.length,
    userMessages: snapshot.messages.filter(
      (message) => message.sourceType === 'user',
    ).length,
    agentMessages: snapshot.messages.filter(
      (message) => message.sourceType === 'agent',
    ).length,
    systemMessages: snapshot.messages.filter(
      (message) => message.sourceType === 'system',
    ).length,
    handoffRequested: Boolean(handoff),
    pause,
    resume,
    cancellation,
    taskStatus: snapshot.tasks.find((item) => item.id === task.id)?.status,
    pendingTaskIds: snapshot.pendingTaskIds,
    graphEdges: snapshot.graphEdges.length,
  };
  const artifacts = path.join(root, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await writeFile(
    path.join(artifacts, 's5-collaboration.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (service.exitCode === null) service.kill();
}
