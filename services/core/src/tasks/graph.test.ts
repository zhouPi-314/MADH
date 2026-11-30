import type { TaskRecord, TaskStatus } from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import {
  calculateWeightedProgress,
  findDependencyCycle,
  parentHierarchyCycle,
  readyTaskIds,
  topologicalOrder,
} from './graph.js';

const observedAt = '2026-11-28T06:20:00.000Z';

function task(
  id: string,
  status: TaskStatus,
  weight: number,
  completion: number,
): TaskRecord {
  return {
    id,
    projectId: 'project.graph',
    parentTaskId: null,
    title: id,
    description: '',
    priority: 'normal',
    weight,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: [],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: [],
    status,
    completion,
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
  };
}

function edge(taskId: string, dependsOnTaskId: string) {
  return {
    projectId: 'project.graph',
    taskId,
    dependsOnTaskId,
  };
}

describe('dependency graph', () => {
  it('returns the exact cycle through three tasks', () => {
    const tasks = [
      task('task.a', 'planned', 1, 0),
      task('task.b', 'planned', 1, 0),
      task('task.c', 'planned', 1, 0),
    ];
    const dependencies = [
      edge('task.a', 'task.b'),
      edge('task.b', 'task.c'),
      edge('task.c', 'task.a'),
    ];

    expect(findDependencyCycle(tasks, dependencies)).toEqual([
      'task.a',
      'task.b',
      'task.c',
      'task.a',
    ]);
  });

  it('rejects duplicate and self edges', () => {
    const tasks = [
      task('task.a', 'planned', 1, 0),
      task('task.b', 'planned', 1, 0),
    ];

    expect(() =>
      topologicalOrder(tasks, [edge('task.a', 'task.a')]),
    ).toThrow(/self dependency/i);
    expect(() =>
      topologicalOrder(tasks, [
        edge('task.b', 'task.a'),
        edge('task.b', 'task.a'),
      ]),
    ).toThrow(/duplicate dependency/i);
  });

  it('rejects an edge to a missing task', () => {
    expect(() =>
      topologicalOrder(
        [task('task.a', 'planned', 1, 0)],
        [edge('task.a', 'task.missing')],
      ),
    ).toThrow(/missing dependency task/i);
  });

  it('orders independent tasks by ID and places prerequisites first', () => {
    const tasks = [
      task('task.c', 'planned', 1, 0),
      task('task.a', 'planned', 1, 0),
      task('task.b', 'planned', 1, 0),
    ];
    const dependencies = [edge('task.b', 'task.c')];

    expect(topologicalOrder(tasks, dependencies)).toEqual([
      'task.a',
      'task.c',
      'task.b',
    ]);
  });

  it('returns only ready tasks whose prerequisites completed', () => {
    const tasks = [
      task('task.a', 'completed', 1, 1),
      task('task.b', 'ready', 1, 0),
      task('task.c', 'ready', 1, 0),
      task('task.d', 'planned', 1, 0),
    ];
    const dependencies = [
      edge('task.b', 'task.a'),
      edge('task.c', 'task.d'),
    ];

    expect(
      readyTaskIds(tasks, dependencies, new Set(['task.a'])),
    ).toEqual(['task.b']);
  });

  it('returns the exact parent hierarchy cycle', () => {
    const first = task('task.first', 'planned', 1, 0);
    const second = task('task.second', 'planned', 1, 0);
    first.parentTaskId = 'task.second';

    expect(parentHierarchyCycle([first, second], 'task.second', 'task.first')).toEqual([
      'task.second',
      'task.first',
      'task.second',
    ]);
  });
});

describe('calculateWeightedProgress', () => {
  it('excludes cancelled and skipped work from both sides of the formula', () => {
    expect(
      calculateWeightedProgress([
        task('task.a', 'completed', 3, 1),
        task('task.b', 'running', 1, 0.5),
        task('task.c', 'cancelled', 10, 0),
        task('task.d', 'skipped', 20, 0),
      ]),
    ).toEqual({
      completion: 0.875,
      known: true,
      totalWeight: 4,
      completedWeight: 3.5,
    });
  });

  it('reports unknown instead of a false completion for no remaining work', () => {
    expect(
      calculateWeightedProgress([
        task('task.a', 'cancelled', 3, 0),
        task('task.b', 'skipped', 1, 0),
      ]),
    ).toEqual({
      completion: 0,
      known: false,
      totalWeight: 0,
      completedWeight: 0,
    });
  });
});
