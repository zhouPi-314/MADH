import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type {
  ExecutionResult,
  ProjectRecord,
  TaskRecord,
} from '@madh/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import type { DatabaseHandle } from '../persistence/database.js';
import { createTaskRegistryStore } from '../tasks/registry.js';
import { createExecutionStore } from './store.js';

const temporaryDirectories: string[] = [];
const startedAt = '2026-11-29T03:00:00.000Z';
const finishedAt = '2026-11-29T03:00:01.000Z';

async function createDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-execution-'));
  temporaryDirectories.push(directory);
  return directory;
}

function running(): ExecutionResult {
  return {
    id: 'execution.one',
    projectId: 'project.madh',
    taskId: 'task.one',
    agentId: 'agent.fixture',
    adapterId: 'adapter.fixture',
    status: 'running',
    startedAt,
    finishedAt: null,
    taskRevision: 2,
    summary: '',
    artifacts: [],
    testResults: [],
    usage: null,
    errorCode: null,
    errorMessage: null,
    evidence: null,
  };
}

function failed(): ExecutionResult {
  return {
    ...running(),
    status: 'failed',
    finishedAt,
    taskRevision: 3,
    errorCode: 'adapter_failed',
    errorMessage: 'Adapter failed',
    usage: {
      trust: 'unavailable',
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      durationMs: 1_000,
    },
  };
}

function seedParents(database: DatabaseHandle): void {
  const registry = createTaskRegistryStore(database);
  const project: ProjectRecord = {
    id: 'project.madh',
    name: 'MADH',
    description: '',
    status: 'active',
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  const task: TaskRecord = {
    id: 'task.one',
    projectId: project.id,
    parentTaskId: null,
    title: 'Execute task',
    description: '',
    priority: 'normal',
    weight: 1,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: [],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: [],
    status: 'running',
    completion: 0,
    assignment: {
      agentId: 'agent.fixture',
      source: 'manual',
      reason: 'Fixture',
      assignedAt: startedAt,
    },
    acceptanceGates: [],
    reviewStatus: 'pending',
    artifacts: [],
    testResults: [],
    revision: 2,
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  registry.upsertProject(project);
  registry.upsertTask(task);
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('ExecutionStore', () => {
  it('persists a running session and its terminal result across reopen', async () => {
    const directory = await createDirectory();
    const firstDatabase = openDatabase(directory);
    seedParents(firstDatabase);
    const firstStore = createExecutionStore(firstDatabase);
    firstStore.save(running());
    firstStore.save(failed());
    firstStore.close();

    const secondDatabase = openDatabase(directory);
    const secondStore = createExecutionStore(secondDatabase);
    expect(secondStore.get('execution.one')).toMatchObject({
      status: 'failed',
      errorCode: 'adapter_failed',
    });
    expect(
      secondStore.listForTask('project.madh', 'task.one'),
    ).toHaveLength(1);
    secondStore.close();
  });

  it('rejects mutation of a terminal session', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    seedParents(database);
    const store = createExecutionStore(database);
    store.save(running());
    store.save(failed());

    expect(() =>
      store.save({
        ...failed(),
        summary: 'Late overwrite',
      }),
    ).toThrow(/terminal/i);
    store.close();
  });
});
