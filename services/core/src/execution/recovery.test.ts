import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  ProjectRecordSchema,
  TaskRecordSchema,
  type ProjectRecord,
  type TaskRecord,
} from '@madh/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import type { DatabaseHandle } from '../persistence/database.js';
import { createTaskRegistryStore } from '../tasks/registry.js';
import { createEventStore } from '../persistence/event-store.js';
import { buildApp } from '../http/app.js';
import { recoverInterruptedExecutions } from './recovery.js';
import { createExecutionStore } from './store.js';

const databases: DatabaseHandle[] = [];
const temporaryDirectories: string[] = [];
const observedAt = '2026-11-29T04:00:00.000Z';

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

function project(): ProjectRecord {
  return ProjectRecordSchema.parse({
    id: 'project.recovery',
    name: 'Recovery',
    description: '',
    workspaceRoot: 'C:\\projects\\recovery',
    status: 'active',
    createdAt: observedAt,
    updatedAt: observedAt,
  });
}

function task(): TaskRecord {
  return TaskRecordSchema.parse({
    id: 'task.recovery',
    projectId: 'project.recovery',
    parentTaskId: null,
    title: 'Recover interrupted execution',
    description: '',
    priority: 'normal',
    weight: 1,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: [],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: ['workspace.read'],
    status: 'running',
    completion: 0,
    assignment: {
      agentId: 'agent.recovery',
      source: 'manual',
      reason: 'Recovery fixture',
      assignedAt: observedAt,
    },
    acceptanceGates: [],
    reviewStatus: 'pending',
    artifacts: [],
    testResults: [],
    revision: 4,
    createdAt: observedAt,
    updatedAt: observedAt,
  });
}

describe('interrupted execution recovery', () => {
  it('marks persisted running work failed and emits one recovery event', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'madh-recovery-'));
    temporaryDirectories.push(directory);
    const database = openDatabase(directory);
    databases.push(database);
    const taskRegistry = createTaskRegistryStore(database);
    taskRegistry.upsertProject(project());
    taskRegistry.upsertTask(task());
    const executionStore = createExecutionStore(database);
    executionStore.save({
      id: 'execution.recovery',
      projectId: 'project.recovery',
      taskId: 'task.recovery',
      agentId: 'agent.recovery',
      adapterId: 'adapter.recovery',
      status: 'running',
      startedAt: observedAt,
      finishedAt: null,
      taskRevision: 4,
      summary: '',
      artifacts: [],
      testResults: [],
      usage: null,
      errorCode: null,
      errorMessage: null,
      evidence: null,
    });
    const events: Array<{ eventType: string; payload: unknown }> = [];

    const recovered = recoverInterruptedExecutions({
      now: () => new Date('2026-11-29T05:00:00.000Z'),
      taskRegistry,
      executionStore,
      appendEvent: (event) => events.push(event),
    });

    expect(recovered).toBe(1);
    expect(executionStore.get('execution.recovery')).toMatchObject({
      status: 'failed',
      errorCode: 'service_interrupted',
      finishedAt: '2026-11-29T05:00:00.000Z',
    });
    expect(
      taskRegistry.getTask('project.recovery', 'task.recovery'),
    ).toMatchObject({
      status: 'failed',
      revision: 5,
    });
    expect(events).toEqual([
      {
        eventType: 'execution.interrupted',
        payload: {
          projectId: 'project.recovery',
          executionId: 'execution.recovery',
          taskId: 'task.recovery',
          agentId: 'agent.recovery',
        },
        taskId: 'task.recovery',
        agentInstanceId: 'agent.recovery',
        severity: 'warning',
      },
    ]);
  });

  it('recovers stale running work while the application is starting', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'madh-recovery-app-'));
    temporaryDirectories.push(directory);
    const dataDirectory = path.join(directory, 'data');
    const uiDirectory = path.join(directory, 'ui');
    await import('node:fs/promises').then(({ mkdir }) =>
      mkdir(uiDirectory, { recursive: true }),
    );
    const database = openDatabase(dataDirectory);
    databases.push(database);
    const taskRegistry = createTaskRegistryStore(database);
    taskRegistry.upsertProject(project());
    taskRegistry.upsertTask(task());
    const executionStore = createExecutionStore(database);
    executionStore.save({
      id: 'execution.recovery',
      projectId: 'project.recovery',
      taskId: 'task.recovery',
      agentId: 'agent.recovery',
      adapterId: 'adapter.recovery',
      status: 'running',
      startedAt: observedAt,
      finishedAt: null,
      taskRevision: 4,
      summary: '',
      artifacts: [],
      testResults: [],
      usage: null,
      errorCode: null,
      errorMessage: null,
      evidence: null,
    });
    const eventStore = createEventStore(database);

    const app = await buildApp(
      {
        host: '127.0.0.1',
        port: 41234,
        dataDirectory,
        uiDirectory,
        bootstrapToken: 'recovery-test-token-0123456789',
        parentPid: null,
      },
      {
        database,
        eventStore,
        taskRegistry,
        executionStore,
      },
    );
    try {
      expect(executionStore.get('execution.recovery')).toMatchObject({
        status: 'failed',
        errorCode: 'service_interrupted',
      });
      expect(
        taskRegistry.getTask('project.recovery', 'task.recovery'),
      ).toMatchObject({
        status: 'failed',
      });
      expect(
        eventStore
          .listAfter(0, 20)
          .map((event) => event.eventType),
      ).toContain('execution.interrupted');
    } finally {
      await app.close();
    }
  });
});
