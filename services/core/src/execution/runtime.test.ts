import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  TaskRecordSchema,
  type AgentRecord,
  type ProjectRecord,
  type TaskRecord,
} from '@madh/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCancellationCoordinator } from '../collaboration/cancellation.js';
import { createBudgetRuntime } from '../budget/runtime.js';
import { openDatabase } from '../persistence/database.js';
import type { DatabaseHandle } from '../persistence/database.js';
import { createTaskRegistryStore } from '../tasks/registry.js';
import { createExecutionStore } from './store.js';
import { createHmacExecutionSigner } from './evidence.js';
import {
  ExecutionRuntimeError,
  createExecutionRuntime,
  type AgentExecutor,
} from './runtime.js';
import { authorizeTaskExecution } from '../agents/authorization.js';

const temporaryDirectories: string[] = [];
const databases: DatabaseHandle[] = [];
const observedAt = '2026-11-29T04:00:00.000Z';

async function createFixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-execution-runtime-'));
  temporaryDirectories.push(directory);
  const database = openDatabase(directory);
  databases.push(database);
  const taskRegistry = createTaskRegistryStore(database);
  taskRegistry.upsertProject(projectRecord());
  taskRegistry.upsertTask(taskRecord());
  const executionStore = createExecutionStore(database);
  const cancellationCoordinator = createCancellationCoordinator();
  const budgetRuntime = createBudgetRuntime({
    mode: 'manual',
    totalTokens: 1_000,
    inputTokens: null,
    outputTokens: null,
    perCallTokens: 500,
    maxCalls: 10,
    maxRetries: 2,
    maxConcurrency: 2,
    maxDurationMs: 10_000,
    maxCostUsd: null,
    overLimit: 'block',
  });
  const events: Array<{ eventType: string; payload: unknown }> = [];
  const task = taskRecord();
  const agent = agentRecord();
  const registry = {
    get: (agentId: string) => (agentId === agent.id ? agent : null),
  };
  return {
    directory,
    database,
    executionStore,
    cancellationCoordinator,
    budgetRuntime,
    events,
    task,
    agent,
  };
}

function projectRecord(): ProjectRecord {
  return {
    id: 'project.madh',
    name: 'MADH',
    description: '',
    workspaceRoot: 'C:\\projects\\madh',
    status: 'active',
    createdAt: observedAt,
    updatedAt: observedAt,
  };
}

function agentRecord(): AgentRecord {
  return {
    id: 'agent.fixture',
    displayName: 'Fixture Agent',
    provider: 'Fixture',
    kind: 'cli',
    adapterId: 'adapter.fixture',
    source: 'test',
    version: '1.0.0',
    installLocation: 'C:\\fixture\\agent.exe',
    endpoint: null,
    authStatus: 'not_required',
    verificationLevel: 'callable',
    health: 'healthy',
    costClass: 'local_compute',
    capabilities: [
      {
        id: 'cli.execute',
        name: 'CLI execution',
        supported: true,
        evidence: 'Protocol probe passed',
      },
    ],
    evidence: [
      {
        kind: 'protocol',
        source: 'fixture',
        summary: 'Protocol probe passed',
        observedAt,
      },
    ],
    lastCheckedAt: observedAt,
  };
}

function taskRecord(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return TaskRecordSchema.parse({
    id: 'task.one',
    projectId: 'project.madh',
    parentTaskId: null,
    title: 'Execute through Agent',
    description: '',
    priority: 'normal',
    weight: 1,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: ['cli.execute'],
    candidateAgentIds: ['agent.fixture'],
    budgetPolicyId: null,
    permissionScope: ['workspace.read'],
    status: 'assigned',
    completion: 0,
    assignment: {
      agentId: 'agent.fixture',
      source: 'manual',
      reason: 'Fixture assignment',
      assignedAt: observedAt,
    },
    acceptanceGates: [],
    reviewStatus: 'pending',
    artifacts: [],
    testResults: [],
    revision: 3,
    createdAt: observedAt,
    updatedAt: observedAt,
    ...overrides,
  });
}

function taskStore(initial: TaskRecord) {
  let current = initial;
  return {
    getTask: () => current,
    getProject: () => projectRecord(),
    updateTask: vi.fn((update: TaskRecord, expectedRevision: number) => {
      expect(update.revision).toBe(current.revision);
      expect(expectedRevision).toBe(current.revision);
      current = TaskRecordSchema.parse({
        ...update,
        revision: current.revision + 1,
      });
      return current;
    }),
  };
}

afterEach(async () => {
  for (const database of databases.splice(0)) {
    database.close();
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('ExecutionRuntime', () => {
  it('reserves and authorizes before invocation, then settles and signs evidence', async () => {
    const fixture = await createFixture();
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: (event) => fixture.events.push(event),
      authorize: () => ({ ok: true, grantedPermissions: [] }),
      now: () => new Date(observedAt),
      idFactory: () => 'execution.one',
    });
    const executor: AgentExecutor = {
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      async execute(request) {
        expect(fixture.budgetRuntime.summary()).toMatchObject({
          activeCalls: 1,
          calls: 1,
        });
        expect(request.instruction).toBe('Implement the task.');
        expect(request.workspaceRoot).toBe('C:\\projects\\madh');
        expect(request.sandbox).toEqual({
          workspaceAccess: 'read',
          filesystemAccess: 'none',
          network: 'deny',
        });
        request.onActivity?.({
          phase: 'started',
          detail: 'Adapter started',
        });
        return {
          summary: 'Implementation complete.',
          artifacts: ['src/feature.ts'],
          testResults: ['pnpm test: 4 passed'],
          usage: {
            trust: 'actual',
            inputTokens: 10,
            outputTokens: 5,
            costUsd: null,
            durationMs: 250,
          },
        };
      },
    };
    runtime.register(executor);

    const result = await runtime.execute({
      projectId: fixture.task.projectId,
      taskId: fixture.task.id,
      expectedRevision: fixture.task.revision,
      instruction: 'Implement the task.',
      estimatedInputTokens: 100,
      estimatedOutputTokens: 100,
      estimatedCostUsd: null,
      requestedDurationMs: 1_000,
      isRetry: false,
    });

    expect(result).toMatchObject({
      status: 'completed',
      taskRevision: 5,
      summary: 'Implementation complete.',
      usage: { trust: 'actual' },
    });
    expect(store.getTask()).toMatchObject({
      status: 'review',
      revision: 5,
      artifacts: ['src/feature.ts'],
      testResults: ['pnpm test: 4 passed'],
    });
    expect(fixture.budgetRuntime.summary()).toMatchObject({
      usedActualTokens: 15,
      calls: 1,
      activeCalls: 0,
    });
    expect(result.evidence).not.toBeNull();
    expect(
      createHmacExecutionSigner('execution-test-secret-0123456789').verify(
        result.evidence?.payload,
        result.evidence?.signature ?? '',
      ),
    ).toBe(true);
    expect(fixture.events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'budget.reserved',
        'budget.authorized',
        'execution.started',
        'collaboration.agent_message',
        'budget.settled',
        'execution.completed',
        'collaboration.agent_activity',
      ]),
    );
  });

  it('settles an authorized call as unavailable when the adapter fails', async () => {
    const fixture = await createFixture();
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: (event) => fixture.events.push(event),
      authorize: () => ({ ok: true, grantedPermissions: [] }),
      now: () => new Date(observedAt),
      idFactory: () => 'execution.one',
    });
    runtime.register({
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      async execute() {
        throw new Error('fixture failure');
      },
    });

    const result = await runtime.execute({
      projectId: fixture.task.projectId,
      taskId: fixture.task.id,
      expectedRevision: fixture.task.revision,
      instruction: 'Fail safely.',
      estimatedInputTokens: 100,
      estimatedOutputTokens: 100,
      estimatedCostUsd: null,
      requestedDurationMs: 1_000,
      isRetry: false,
    });

    expect(result).toMatchObject({
      status: 'failed',
      errorCode: 'adapter_failed',
    });
    expect(store.getTask()).toMatchObject({
      status: 'failed',
      revision: 5,
    });
    expect(fixture.budgetRuntime.summary()).toMatchObject({
      activeCalls: 0,
      unknownUsageRecords: 1,
    });
  });

  it('does not invoke an adapter when budget rejection happens first', async () => {
    const fixture = await createFixture();
    fixture.budgetRuntime.replacePolicy({
      mode: 'manual',
      totalTokens: 100,
      inputTokens: null,
      outputTokens: null,
      perCallTokens: 60,
      maxCalls: 2,
      maxRetries: 0,
      maxConcurrency: 1,
      maxDurationMs: 10_000,
      maxCostUsd: null,
      overLimit: 'block',
    });
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: () => undefined,
      authorize: () => ({ ok: true, grantedPermissions: [] }),
    });
    const execute = vi.fn();
    runtime.register({
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      execute,
    });

    await expect(
      runtime.execute({
        projectId: fixture.task.projectId,
        taskId: fixture.task.id,
        expectedRevision: fixture.task.revision,
        instruction: 'Too large.',
        estimatedInputTokens: 70,
        estimatedOutputTokens: 40,
        estimatedCostUsd: null,
        requestedDurationMs: 1_000,
        isRetry: false,
      }),
    ).rejects.toMatchObject<Partial<ExecutionRuntimeError>>({
      code: 'per_call_limit',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(store.getTask().revision).toBe(3);
  });

  it('aborts the adapter and acknowledges cancellation only after it stops', async () => {
    const fixture = await createFixture();
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: () => undefined,
      authorize: () => ({ ok: true, grantedPermissions: [] }),
      idFactory: () => 'execution.one',
    });
    let started!: () => void;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    runtime.register({
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      async execute(_request, signal) {
        started();
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true },
          );
        });
        throw new Error('unreachable');
      },
    });

    const execution = runtime.execute({
      projectId: fixture.task.projectId,
      taskId: fixture.task.id,
      expectedRevision: fixture.task.revision,
      instruction: 'Wait.',
      estimatedInputTokens: 100,
      estimatedOutputTokens: 100,
      estimatedCostUsd: null,
      requestedDurationMs: 5_000,
      isRetry: false,
    });
    await began;
    const cancellation = await fixture.cancellationCoordinator.cancel(
      fixture.task.id,
      'User cancelled',
    );
    const result = await execution;

    expect(cancellation).toMatchObject({
      acknowledged: true,
      status: 'acknowledged',
    });
    expect(result.status).toBe('cancelled');
    expect(store.getTask().status).toBe('running');
    expect(fixture.budgetRuntime.summary().activeCalls).toBe(0);
  });

  it('suspends and resumes the active adapter through the coordinator', async () => {
    const fixture = await createFixture();
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: () => undefined,
      authorize: () => ({ ok: true, grantedPermissions: [] }),
      idFactory: () => 'execution.one',
    });
    const pause = vi.fn(async () => undefined);
    const resume = vi.fn(async () => undefined);
    let controlReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      controlReady = resolve;
    });
    let finish!: () => void;
    runtime.register({
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      async execute(request) {
        request.onControl?.({ pause, resume });
        controlReady();
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return {
          summary: 'Resumed and finished.',
          artifacts: [],
          testResults: [],
          usage: {
            trust: 'unavailable',
            inputTokens: null,
            outputTokens: null,
            costUsd: null,
            durationMs: 1,
          },
        };
      },
    });

    const execution = runtime.execute({
      projectId: fixture.task.projectId,
      taskId: fixture.task.id,
      expectedRevision: fixture.task.revision,
      instruction: 'Pause safely.',
      estimatedInputTokens: 10,
      estimatedOutputTokens: 10,
      estimatedCostUsd: null,
      requestedDurationMs: 5_000,
      isRetry: false,
    });
    await ready;

    await expect(
      fixture.cancellationCoordinator.pause(
        fixture.task.id,
        'Review before continuing',
      ),
    ).resolves.toMatchObject({
      acknowledged: true,
      status: 'acknowledged',
    });
    expect(pause).toHaveBeenCalledOnce();
    store.updateTask(
      { ...store.getTask(), status: 'blocked' },
      store.getTask().revision,
    );

    await expect(
      fixture.cancellationCoordinator.resume(
        fixture.task.id,
        'Continue',
      ),
    ).resolves.toMatchObject({
      acknowledged: true,
      status: 'acknowledged',
    });
    expect(resume).toHaveBeenCalledOnce();
    store.updateTask(
      { ...store.getTask(), status: 'running' },
      store.getTask().revision,
    );
    finish();
    await expect(execution).resolves.toMatchObject({
      status: 'completed',
      summary: 'Resumed and finished.',
      taskRevision: 7,
    });
    expect(store.getTask()).toMatchObject({
      status: 'review',
      revision: 7,
    });
  });

  it('fails a timed-out execution instead of leaving the task running', async () => {
    const fixture = await createFixture();
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: () => undefined,
      authorize: () => ({ ok: true, grantedPermissions: [] }),
      idFactory: () => 'execution.one',
    });
    runtime.register({
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      async execute(_request, signal) {
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new Error('timeout')),
            { once: true },
          );
        });
      },
    });

    const result = await runtime.execute({
      projectId: fixture.task.projectId,
      taskId: fixture.task.id,
      expectedRevision: fixture.task.revision,
      instruction: 'Time out.',
      estimatedInputTokens: 100,
      estimatedOutputTokens: 100,
      estimatedCostUsd: null,
      requestedDurationMs: 20,
      isRetry: false,
    });

    expect(result).toMatchObject({
      status: 'failed',
      errorCode: 'execution_timeout',
    });
    expect(store.getTask().status).toBe('failed');
  });

  it('denies execution before budget reservation when role authorization fails', async () => {
    const fixture = await createFixture();
    fixture.task.permissionScope = ['workspace.write'];
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: () => undefined,
      authorize: (task, agentId) =>
        authorizeTaskExecution(
          task,
          agentId,
          [
            {
              id: 'role.reader',
              name: 'Reader',
              description: '',
              permissions: ['workspace.read'],
            },
          ],
          [
            {
              roleId: 'role.reader',
              agentId: fixture.agent.id,
              enabled: true,
            },
          ],
        ),
    });
    const execute = vi.fn();
    runtime.register({
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      execute,
    });

    await expect(
      runtime.execute({
        projectId: fixture.task.projectId,
        taskId: fixture.task.id,
        expectedRevision: fixture.task.revision,
        instruction: 'Attempt write without a grant.',
        estimatedInputTokens: 10,
        estimatedOutputTokens: 10,
        estimatedCostUsd: null,
        requestedDurationMs: 1_000,
        isRetry: false,
      }),
    ).rejects.toMatchObject<Partial<ExecutionRuntimeError>>({
      code: 'permission_denied',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(fixture.budgetRuntime.summary()).toMatchObject({
      calls: 0,
      activeCalls: 0,
    });
  });

  it('requires process.spawn in addition to workspace permissions for CLI execution', async () => {
    const fixture = await createFixture();
    fixture.task.permissionScope = ['workspace.read'];
    const store = taskStore(fixture.task);
    const runtime = createExecutionRuntime({
      agentRegistry: {
        get: () => fixture.agent,
      },
      taskRegistry: store as never,
      budgetRuntime: fixture.budgetRuntime,
      cancellationCoordinator: fixture.cancellationCoordinator,
      executionStore: fixture.executionStore,
      signer: createHmacExecutionSigner('execution-test-secret-0123456789'),
      appendEvent: () => undefined,
      authorize: (task, agentId) =>
        authorizeTaskExecution(
          task,
          agentId,
          [
            {
              id: 'role.reader',
              name: 'Reader',
              description: '',
              permissions: ['workspace.read'],
            },
          ],
          [
            {
              roleId: 'role.reader',
              agentId: fixture.agent.id,
              enabled: true,
            },
          ],
        ),
    });
    runtime.register({
      agentId: fixture.agent.id,
      adapterId: fixture.agent.adapterId,
      async execute() {
        return {
          summary: 'should not run',
          artifacts: [],
          testResults: [],
          usage: {
            trust: 'unavailable',
            inputTokens: null,
            outputTokens: null,
            costUsd: null,
            durationMs: 0,
          },
        };
      },
    });

    await expect(
      runtime.execute({
        projectId: fixture.task.projectId,
        taskId: fixture.task.id,
        expectedRevision: fixture.task.revision,
        instruction: 'Read-only task.',
        estimatedInputTokens: 10,
        estimatedOutputTokens: 10,
        estimatedCostUsd: null,
        requestedDurationMs: 1_000,
        isRetry: false,
      }),
    ).rejects.toMatchObject<Partial<ExecutionRuntimeError>>({
      code: 'permission_denied',
    });
  });
});
