import type { TaskRecord, TaskStatus } from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import { validateTaskTransition } from './state-machine.js';

const observedAt = '2026-11-28T06:10:00.000Z';

function task(
  status: TaskStatus,
  overrides: Partial<TaskRecord> = {},
): TaskRecord {
  return {
    id: 'task.fixture',
    projectId: 'project.fixture',
    parentTaskId: null,
    title: 'Fixture task',
    description: '',
    priority: 'normal',
    weight: 1,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: [],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: [],
    status,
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

describe('validateTaskTransition', () => {
  it('allows a planned task to become ready', () => {
    expect(validateTaskTransition(task('planned'), 'ready')).toEqual({
      ok: true,
    });
  });

  it('rejects an assigned task without an Agent assignment', () => {
    expect(validateTaskTransition(task('ready'), 'assigned')).toEqual({
      ok: false,
      code: 'assignment_required',
      message: 'Assigned status requires an Agent assignment',
    });
  });

  it('rejects completion with pending or failed acceptance gates', () => {
    const candidate = task('review', {
      completion: 1,
      reviewStatus: 'approved',
      acceptanceGates: [
        {
          id: 'gate.test',
          name: 'Test',
          kind: 'test',
          status: 'failed',
          evidence: 'failing output',
        },
      ],
    });

    expect(validateTaskTransition(candidate, 'completed')).toEqual({
      ok: false,
      code: 'acceptance_incomplete',
      message: 'Completion requires all acceptance gates to pass',
    });
  });

  it('allows a fully evidenced review task to complete', () => {
    const candidate = task('review', {
      completion: 1,
      reviewStatus: 'approved',
      acceptanceGates: [
        {
          id: 'gate.test',
          name: 'Test',
          kind: 'test',
          status: 'passed',
          evidence: '12 tests passed',
        },
      ],
    });

    expect(validateTaskTransition(candidate, 'completed')).toEqual({
      ok: true,
    });
  });

  it('allows a user to cancel work during review', () => {
    expect(validateTaskTransition(task('review'), 'cancelled')).toEqual({
      ok: true,
    });
  });

  it('rejects every transition out of a terminal status', () => {
    expect(validateTaskTransition(task('completed'), 'running')).toEqual({
      ok: false,
      code: 'invalid_transition',
      message: 'Completed task is terminal',
    });
  });
});
