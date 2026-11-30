import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type {
  ProjectRecord,
  TaskDependency,
  TaskRecord,
} from '@madh/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import { createTaskRegistryStore } from './registry.js';

const temporaryDirectories: string[] = [];
const observedAt = '2026-11-28T07:00:00.000Z';

async function createDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-task-registry-'));
  temporaryDirectories.push(directory);
  return directory;
}

function project(
  id = 'project.madh',
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id,
    name: 'MADH',
    description: 'Fixture project',
    status: 'active',
    createdAt: observedAt,
    updatedAt: observedAt,
    ...overrides,
  };
}

function task(
  id: string,
  projectId = 'project.madh',
  overrides: Partial<TaskRecord> = {},
): TaskRecord {
  return {
    id,
    projectId,
    parentTaskId: null,
    title: id,
    description: '',
    priority: 'normal',
    weight: 1,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: [],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: [],
    status: 'planned',
    completion: 0,
    assignment: {
      agentId: null,
      source: 'none',
      reason: null,
      assignedAt: null,
    },
    acceptanceGates: [],
    reviewStatus: 'pending',
    artifacts: [],
    testResults: [],
    revision: 0,
    createdAt: observedAt,
    updatedAt: observedAt,
    ...overrides,
  };
}

function edge(taskId: string, dependsOnTaskId: string): TaskDependency {
  return {
    projectId: 'project.madh',
    taskId,
    dependsOnTaskId,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('TaskRegistryStore', () => {
  it('persists and updates projects and tasks across reopen', async () => {
    const directory = await createDirectory();
    const firstDatabase = openDatabase(directory);
    const firstStore = createTaskRegistryStore(firstDatabase);
    firstStore.upsertProject(project());
    firstStore.upsertTask(task('task.graph'));
    firstStore.upsertTask(task('task.graph'));
    firstStore.updateTask(
      task('task.graph', 'project.madh', {
        title: 'Persistent task graph',
        weight: 8,
        revision: 0,
        updatedAt: '2026-11-28T07:05:00.000Z',
      }),
      0,
    );
    firstStore.close();

    const secondDatabase = openDatabase(directory);
    const secondStore = createTaskRegistryStore(secondDatabase);
    expect(secondStore.getProject('project.madh')).toMatchObject({
      id: 'project.madh',
      status: 'active',
    });
    expect(secondStore.getTask('project.madh', 'task.graph')).toMatchObject({
      title: 'Persistent task graph',
      weight: 8,
    });
    expect(secondStore.listTasks('project.madh')).toHaveLength(1);
    secondStore.close();
  });

  it('isolates tasks and dependencies by project', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createTaskRegistryStore(database);
    store.upsertProject(project('project.alpha'));
    store.upsertProject(project('project.beta'));
    store.upsertTask(task('task.alpha', 'project.alpha'));
    store.upsertTask(task('task.beta', 'project.beta'));
    store.replaceDependencies('project.alpha', []);
    store.replaceDependencies('project.beta', []);

    expect(store.listTasks('project.alpha').map((item) => item.id)).toEqual([
      'task.alpha',
    ]);
    expect(store.listDependencies('project.alpha')).toEqual([]);
    expect(store.listDependencies('project.beta')).toEqual([]);
    store.close();
  });

  it('returns null for missing project and task IDs', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createTaskRegistryStore(database);

    expect(store.getProject('project.missing')).toBeNull();
    expect(store.getTask('project.missing', 'task.missing')).toBeNull();
    store.close();
  });

  it('rejects task persistence without its project', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createTaskRegistryStore(database);

    expect(() => store.upsertTask(task('task.orphan'))).toThrow(
      /FOREIGN KEY constraint failed/i,
    );
    store.close();
  });

  it('rolls back dependency replacement when the proposed graph has a cycle', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createTaskRegistryStore(database);
    store.upsertProject(project());
    store.upsertTask(task('task.a'));
    store.upsertTask(task('task.b'));
    store.replaceDependencies('project.madh', [edge('task.a', 'task.b')]);

    expect(() =>
      store.replaceDependencies('project.madh', [
        edge('task.a', 'task.b'),
        edge('task.b', 'task.a'),
      ]),
    ).toThrow(/dependency cycle/i);
    expect(store.listDependencies('project.madh')).toEqual([
      edge('task.a', 'task.b'),
    ]);
    store.close();
  });

  it('rejects a stale task write without overwriting a newer revision', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createTaskRegistryStore(database);
    store.upsertProject(project());
    store.upsertTask(task('task.concurrent'));

    const firstUpdate = task('task.concurrent', 'project.madh', {
      title: 'First writer',
      revision: 1,
      updatedAt: '2026-11-28T07:05:00.000Z',
    });
    store.updateTask(firstUpdate, 0);

    expect(() =>
      store.updateTask(
        task('task.concurrent', 'project.madh', {
          title: 'Stale writer',
          revision: 1,
          updatedAt: '2026-11-28T07:06:00.000Z',
        }),
        0,
      ),
    ).toThrow(/revision conflict/i);
    expect(store.getTask('project.madh', 'task.concurrent')).toMatchObject({
      title: 'First writer',
      revision: 1,
    });
    store.close();
  });
});
