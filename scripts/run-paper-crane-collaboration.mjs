import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const dataRoot =
  process.env.MADH_USER_DATA_DIR ?? 'D:\\MADH_Data\\V1.0';
const dataDirectory = path.join(dataRoot, 'runtime');
const runId = new Date().toISOString().replaceAll(':', '-').replace('.', '-');
const workspaceRoot = path.join(
  dataRoot,
  'workspaces',
  `paper-crane-${runId}`,
);
const artifactsDirectory = path.join(repositoryRoot, 'artifacts');
const bootstrapToken = randomBytes(32).toString('base64url');

const expected = {
  cranes: 144,
  fullBoxes: 24,
  leftoverCranes: 0,
  missingCranes: 36,
  missingSheets: 18,
};

const problem = [
  '纸鹤题（固定题面，不得增删条件）：',
  '有 72 张正方形彩纸。每只完整纸鹤需要 1/2 张彩纸。每 6 只纸鹤装一盒，',
  '并且展览要求至少准备 30 盒。',
  '',
  '请计算：',
  '1. 现有彩纸最多可以做多少只完整纸鹤；',
  '2. 最多可以装满多少盒，还剩多少只纸鹤；',
  '3. 若达到 30 盒，至少还需要多少只纸鹤和多少张彩纸。',
].join('\n');

await mkdir(workspaceRoot, { recursive: true });
await mkdir(artifactsDirectory, { recursive: true });

const service = spawn(
  process.execPath,
  [path.join(repositoryRoot, 'services', 'core', 'dist', 'main.js')],
  {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      MADH_DATA_DIR: dataDirectory,
      MADH_UI_DIR: path.join(repositoryRoot, 'apps', 'desktop', 'dist', 'ui'),
      MADH_BOOTSTRAP_TOKEN: bootstrapToken,
      MADH_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  },
);

function waitForReady() {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`service startup timed out: ${stderr}`));
    }, 15_000);

    service.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const newline = stdout.indexOf('\n');
      if (newline === -1) return;
      clearTimeout(timer);
      try {
        resolve(JSON.parse(stdout.slice(0, newline)));
      } catch (error) {
        reject(error);
      }
    });
    service.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    service.once('exit', (code) => {
      clearTimeout(timer);
      reject(
        new Error(`service exited before ready: ${String(code)} ${stderr}`),
      );
    });
  });
}

function markerPayload(text, marker) {
  const matches = [
    ...text.matchAll(new RegExp(`${marker}=(\\{[^\\n]+\\})`, 'gu')),
  ];
  if (matches.length === 0) return null;
  try {
    return JSON.parse(matches.at(-1)[1]);
  } catch {
    return null;
  }
}

function sameExpected(value) {
  return (
    value !== null &&
    Number(value.cranes) === expected.cranes &&
    Number(value.fullBoxes) === expected.fullBoxes &&
    Number(value.leftoverCranes) === expected.leftoverCranes &&
    Number(value.missingCranes) === expected.missingCranes &&
    Number(value.missingSheets) === expected.missingSheets
  );
}

function assertReadableExecution(label, execution) {
  if (
    execution.status !== 'completed' ||
    execution.summary.includes('\uFFFD')
  ) {
    throw new Error(
      `${label} output is not readable UTF-8 and cannot enter review`,
    );
  }
}

let client;
const artifact = {
  schemaVersion: '1.0',
  runId,
  generatedAt: new Date().toISOString(),
  status: 'running',
  problem,
  expected,
  workspaceRoot,
  projectId: null,
  roles: [],
  tasks: {},
  executions: {},
  collaboration: null,
  error: null,
};

try {
  const ready = await waitForReady();
  const origin = `http://127.0.0.1:${ready.port}`;
  const bootstrap = await fetch(
    `${origin}/bootstrap?token=${encodeURIComponent(bootstrapToken)}`,
    { redirect: 'manual' },
  );
  const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('bootstrap did not issue a session');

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
        `${method} ${urlPath} failed with ${response.status}: ${JSON.stringify(payload)}`,
      );
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  client = { origin, request };

  const agentList = (await request('/api/v1/agents')).agents;
  const requiredAgentIds = [
    'agent.codex-cli',
    'agent.deepseek-harness',
    'agent.workbuddy-desktop',
  ];
  const agents = Object.fromEntries(
    requiredAgentIds.map((agentId) => {
      const agent = agentList.find((candidate) => candidate.id === agentId);
      if (!agent) {
        throw new Error(`required Agent is not configured: ${agentId}`);
      }
      if (agent.verificationLevel !== 'callable') {
        throw new Error(
          `required Agent is not callable: ${agentId} (${agent.verificationLevel})`,
        );
      }
      return [agentId, agent];
    }),
  );

  const solverRole = await request('/api/v1/roles', 'POST', {
    id: `role.paper-crane-solver.${randomUUID()}`,
    name: 'Paper Crane Solver',
    description: 'Read-only CLI execution for the frozen paper crane task.',
    permissions: ['process.spawn', 'workspace.read', 'network.access'],
  });
  const reviewerRole = await request('/api/v1/roles', 'POST', {
    id: `role.paper-crane-reviewer.${randomUUID()}`,
    name: 'Paper Crane Independent Reviewer',
    description: 'Controlled desktop execution for independent review.',
    permissions: ['desktop.interact'],
  });
  artifact.roles.push(solverRole, reviewerRole);

  for (const agentId of [
    'agent.codex-cli',
    'agent.deepseek-harness',
  ]) {
    await request('/api/v1/role-bindings', 'POST', {
      roleId: solverRole.id,
      agentId,
      enabled: true,
    });
  }
  await request('/api/v1/role-bindings', 'POST', {
    roleId: reviewerRole.id,
    agentId: 'agent.workbuddy-desktop',
    enabled: true,
  });

  const project = await request('/api/v1/projects', 'POST', {
    name: `纸鹤题协作验收 ${runId}`,
    description:
      '真实双路并行解答、第三方独立复核、结果汇总与人工验收门槛。',
    workspaceRoot,
  });
  artifact.projectId = project.id;

  await request(`/api/v1/projects/${project.id}/messages`, 'POST', {
    content: [
      '本次协作目标：完成纸鹤题的双路并行解答、独立复核和结果汇总。',
      problem,
      '系统只负责自动验证执行证据；最终是否接受仍由人工选择。',
    ].join('\n\n'),
  });

  async function createTask(input) {
    return request(`/api/v1/projects/${project.id}/tasks`, 'POST', {
      priority: 'high',
      permissionScope: ['process.spawn', 'workspace.read', 'network.access'],
      acceptanceGates: [
        {
          id: `gate.${randomUUID()}`,
          name: 'Verified Agent execution',
          kind: 'test',
          status: 'pending',
          evidence: null,
        },
      ],
      ...input,
    });
  }

  const answerA = await createTask({
    title: '并行解答 A：守恒关系法',
    description: '使用总量与单位换算完成计算，并做守恒校验。',
    weight: 10,
    candidateAgentIds: ['agent.codex-cli'],
  });
  const answerB = await createTask({
    title: '并行解答 B：分阶段核算法',
    description: '分别计算当前产出和目标差距，再用盒数统一校验。',
    weight: 10,
    candidateAgentIds: ['agent.deepseek-harness'],
  });
  const review = await createTask({
    title: '独立复核：重现并比较两路答案',
    description:
      '复核者先从题面独立求解，再比较 A/B，不得预设两者正确。',
    weight: 15,
    candidateAgentIds: ['agent.workbuddy-desktop'],
    permissionScope: ['desktop.interact'],
    acceptanceGates: [
      {
        id: `gate.${randomUUID()}`,
        name: 'Independent review verdict',
        kind: 'review',
        status: 'pending',
        evidence: null,
      },
    ],
  });
  const summary = await createTask({
    title: '结果汇总：形成人工可验收结论',
    description: '整合两路答案和独立复核，形成统一结果与验收清单。',
    weight: 10,
    candidateAgentIds: ['agent.codex-cli'],
  });
  const manualAcceptance = await createTask({
    title: '人工验收：确认数值、过程与证据',
    description:
      '由用户检查群聊记录、两路答案、独立复核和汇总结论，决定通过或退回。',
    priority: 'critical',
    weight: 20,
    permissionScope: [],
    acceptanceGates: [
      {
        id: `gate.${randomUUID()}`,
        name: 'Human acceptance',
        kind: 'manual',
        status: 'pending',
        evidence: null,
      },
    ],
  });

  artifact.tasks = {
    answerA: answerA.id,
    answerB: answerB.id,
    review: review.id,
    summary: summary.id,
    manualAcceptance: manualAcceptance.id,
  };

  async function getTask(taskId) {
    const snapshot = await request(
      `/api/v1/projects/${project.id}/snapshot`,
    );
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      throw new Error(`task disappeared after update: ${taskId}`);
    }
    return task;
  }

  async function setDependencies(task, dependsOnTaskIds) {
    await request(
      `/api/v1/projects/${project.id}/tasks/${task.id}/dependencies`,
      'PUT',
      { expectedRevision: task.revision, dependsOnTaskIds },
    );
    return getTask(task.id);
  }

  let reviewTask = await setDependencies(review, [
    answerA.id,
    answerB.id,
  ]);
  let summaryTask = await setDependencies(summary, [review.id]);
  let manualTask = await setDependencies(manualAcceptance, [summary.id]);

  async function transition(task, status) {
    return request(
      `/api/v1/projects/${project.id}/tasks/${task.id}/transition`,
      'POST',
      { expectedRevision: task.revision, status },
    );
  }

  async function prepareAndAssign(task, agentId, reason) {
    let current = await transition(task, 'planned');
    current = await transition(current, 'ready');
    return request(
      `/api/v1/projects/${project.id}/tasks/${task.id}/assignment`,
      'POST',
      { expectedRevision: current.revision, agentId, reason },
    );
  }

  const promptSuffix = [
    '',
    '要求：',
    '- 只使用固定题面中的信息；',
    '- 每一步写明单位；',
    '- 不要声称已经完成人工验收；',
    '- 最后一行必须严格为 FINAL={"cranes":整数,"fullBoxes":整数,"leftoverCranes":整数,"missingCranes":整数,"missingSheets":整数}。',
  ].join('\n');

  const [preparedA, preparedB] = await Promise.all([
    prepareAndAssign(
      answerA,
      'agent.codex-cli',
      'Codex 负责守恒关系法的独立首解。',
    ),
    prepareAndAssign(
      answerB,
      'agent.deepseek-harness',
      'DeepSeek 负责分阶段核算法的独立首解。',
    ),
  ]);

  async function execute(task, instruction, durationMs = 180_000) {
    return request(
      `/api/v1/projects/${project.id}/tasks/${task.id}/executions`,
      'POST',
      {
        expectedRevision: task.revision,
        instruction,
        estimatedInputTokens: 2_000,
        estimatedOutputTokens: 2_000,
        estimatedCostUsd: null,
        requestedDurationMs: durationMs,
        isRetry: false,
      },
    );
  }

  const [executionA, executionB] = await Promise.all([
    execute(
      preparedA,
      [
        '你是并行解答 A。请独立完成下面的纸鹤题，采用守恒关系法。',
        '',
        problem,
        promptSuffix,
      ].join('\n'),
    ),
    execute(
      preparedB,
      [
        '你是并行解答 B。请独立完成下面的纸鹤题，采用分阶段核算法，并在最后做盒数校验。',
        '',
        problem,
        promptSuffix,
      ].join('\n'),
    ),
  ]);
  artifact.executions.answerA = executionA;
  artifact.executions.answerB = executionB;
  assertReadableExecution('answer A', executionA);
  assertReadableExecution('answer B', executionB);

  const answerAFinal = markerPayload(executionA.summary, 'FINAL');
  const answerBFinal = markerPayload(executionB.summary, 'FINAL');

  async function completeWithExecution(task, execution, reviewStatus) {
    const patched = await request(
      `/api/v1/projects/${project.id}/tasks/${task.id}`,
      'PATCH',
      {
        expectedRevision: execution.taskRevision,
        completion: 1,
        reviewStatus,
        acceptanceGates: task.acceptanceGates.map((gate) => ({
          ...gate,
          status: reviewStatus === 'approved' ? 'passed' : 'failed',
          evidence: `execution:${execution.id}`,
        })),
      },
    );
    return transition(patched, 'completed');
  }

  await Promise.all([
    completeWithExecution(answerA, executionA, 'approved'),
    completeWithExecution(answerB, executionB, 'approved'),
  ]);

  const preparedReview = await prepareAndAssign(
    reviewTask,
    'agent.workbuddy-desktop',
    'WorkBuddy 未参与两路首解，负责独立复核。',
  );
  const reviewInstruction = [
    '你是未参与首解的独立复核者。不得因为答案来自其他 Agent 就认定正确。',
    '',
    '第一步：仅根据题面自行计算，先形成自己的答案。',
    '第二步：逐项比较解答 A 和解答 B 的条件、计算、单位与结论。',
    '第三步：只有两路数值与主要推理均正确时才给出 pass。',
    '',
    problem,
    '',
    '解答 A：',
    executionA.summary,
    '',
    '解答 B：',
    executionB.summary,
    '',
    '最后一行必须严格为 REVIEW={"verdict":"pass 或 fail","cranes":整数,"fullBoxes":整数,"leftoverCranes":整数,"missingCranes":整数,"missingSheets":整数,"issues":["..."]}。',
  ].join('\n');
  const reviewExecution = await execute(
    preparedReview,
    reviewInstruction,
    240_000,
  );
  artifact.executions.review = reviewExecution;
  assertReadableExecution('independent review', reviewExecution);
  const reviewVerdict = markerPayload(reviewExecution.summary, 'REVIEW');
  if (
    !reviewVerdict ||
    String(reviewVerdict.verdict).toLowerCase() !== 'pass' ||
    !sameExpected(reviewVerdict)
  ) {
    await request(`/api/v1/projects/${project.id}/tasks/${review.id}`, 'PATCH', {
      expectedRevision: reviewExecution.taskRevision,
      reviewStatus: 'rejected',
      acceptanceGates: review.task.acceptanceGates.map((gate) => ({
        ...gate,
        status: 'failed',
        evidence: `execution:${reviewExecution.id}`,
      })),
    });
    throw new Error('independent review did not return a passing verdict');
  }
  await completeWithExecution(review, reviewExecution, 'approved');

  const preparedSummary = await prepareAndAssign(
    summaryTask,
    'agent.codex-cli',
    'Codex 负责在独立复核通过后形成统一汇总。',
  );
  const summaryExecution = await execute(
    preparedSummary,
    [
      '你是结果汇总者。请基于题面、两路解答和独立复核形成统一、简洁、可人工验收的结论。',
      '再次核对算术，但不要改写题面，不要声称人工已经通过。',
      '',
      problem,
      '',
      `解答 A：\n${executionA.summary}`,
      '',
      `解答 B：\n${executionB.summary}`,
      '',
      `独立复核：\n${reviewExecution.summary}`,
      '',
      '请输出：最终结论、关键计算、两路一致性、仍需人工确认的事项。',
      '最后一行必须严格为 SUMMARY={"cranes":整数,"fullBoxes":整数,"leftoverCranes":整数,"missingCranes":整数,"missingSheets":整数}。',
    ].join('\n'),
    180_000,
  );
  artifact.executions.summary = summaryExecution;
  assertReadableExecution('summary', summaryExecution);
  const summaryFinal = markerPayload(summaryExecution.summary, 'SUMMARY');
  if (!sameExpected(summaryFinal)) {
    throw new Error('summary did not reproduce the expected verified result');
  }
  await completeWithExecution(summary, summaryExecution, 'approved');

  manualTask = await transition(manualTask, 'planned');
  await transition(manualTask, 'ready');
  await request(`/api/v1/projects/${project.id}/messages`, 'POST', {
    content: [
      '自动阶段已完成，人工验收任务保持待处理。',
      '请检查：两路答案是否独立、WorkBuddy 复核是否真正重算、汇总是否与复核一致。',
      '验收通过前，系统不会把人工门禁标记为 passed。',
    ].join('\n'),
    taskId: manualAcceptance.id,
  });

  artifact.executions.answerAFinal = answerAFinal;
  artifact.executions.answerBFinal = answerBFinal;
  artifact.executions.reviewVerdict = reviewVerdict;
  artifact.executions.summaryFinal = summaryFinal;
  artifact.collaboration = await request(
    `/api/v1/projects/${project.id}/collaboration`,
  );
  artifact.status = 'awaiting_human_acceptance';
} catch (error) {
  artifact.status = 'failed';
  artifact.error = {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack ?? null : null,
    status: error?.status ?? null,
    payload: error?.payload ?? null,
  };
} finally {
  artifact.generatedAt = new Date().toISOString();
  const artifactPath = path.join(
    artifactsDirectory,
    'paper-crane-collaboration.json',
  );
  await writeFile(
    artifactPath,
    `${JSON.stringify(artifact, null, 2)}\n`,
    'utf8',
  );
  await writeFile(
    path.join(
      artifactsDirectory,
      `paper-crane-collaboration-${artifact.runId}.json`,
    ),
    `${JSON.stringify(artifact, null, 2)}\n`,
    'utf8',
  );

  if (client) {
    try {
      await client.request('/api/v1/shutdown', 'POST', {});
    } catch {
      // The service may close before returning a response.
    }
  }
  if (service.exitCode === null) {
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        service.kill();
        resolve();
      }, 3_000);
      service.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  process.stdout.write(`${JSON.stringify(artifact, null, 2)}\n`);
}

if (artifact.status !== 'awaiting_human_acceptance') {
  process.exitCode = 1;
}
