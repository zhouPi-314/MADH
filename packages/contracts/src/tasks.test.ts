import { describe, expect, it } from 'vitest';

import {
  ProjectCreateRequestSchema,
  ProjectRecordSchema,
  TaskRecordSchema,
} from './tasks.js';

const observedAt = '2026-11-28T06:00:00.000Z';

function taskRecord() {
  return {
    id: 'task.persist',
    projectId: 'project.madh',
    parentTaskId: null,
    title: 'Persist task graph',
    description: 'Store tasks and dependencies in SQLite.',
    priority: 'high',
    weight: 8,
    estimatedMinutes: 90,
    dueAt: null,
    requiredCapabilities: ['database.sqlite'],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: ['project.write'],
    status: 'review',
    completion: 1,
    assignment: {
      agentId: 'agent.codex-cli',
      source: 'manual',
      reason: 'User selected Codex for the migration review.',
      assignedAt: observedAt,
    },
    acceptanceGates: [
      {
        id: 'gate.tests',
        name: 'Persistence tests pass',
        kind: 'test',
        status: 'passed',
        evidence: 'pnpm --filter @madh/core test registry.test.ts',
      },
      {
        id: 'gate.review',
        name: 'Review approved',
        kind: 'review',
        status: 'passed',
        evidence: 'review-2026-11-28',
      },
    ],
    reviewStatus: 'approved',
    artifacts: ['services/core/src/tasks/registry.ts'],
    testResults: ['services/core/src/tasks/registry.test.ts'],
    revision: 4,
    createdAt: observedAt,
    updatedAt: observedAt,
  };
}

describe('ProjectRecordSchema', () => {
  it('accepts a strict active project record', () => {
    expect(
      ProjectRecordSchema.parse({
        id: 'project.madh',
        name: 'MADH V1.0',
        description: 'Local multi-Agent control plane.',
        status: 'active',
        createdAt: observedAt,
        updatedAt: observedAt,
      }),
    ).toMatchObject({
      id: 'project.madh',
      status: 'active',
    });
  });

  it('requires an absolute-capable workspace path when creating a project', () => {
    expect(() =>
      ProjectCreateRequestSchema.parse({
        name: 'Missing workspace',
        description: '',
      }),
    ).toThrow(/workspaceRoot/i);
    expect(
      ProjectCreateRequestSchema.parse({
        name: 'Workspace project',
        description: '',
        workspaceRoot: 'D:\\projects\\workspace-project',
      }),
    ).toMatchObject({
      workspaceRoot: 'D:\\projects\\workspace-project',
    });
  });
});

describe('TaskRecordSchema', () => {
  it('accepts a completed-eligible task with evidence-backed gates', () => {
    expect(TaskRecordSchema.parse(taskRecord())).toMatchObject({
      id: 'task.persist',
      weight: 8,
      reviewStatus: 'approved',
      revision: 4,
    });
  });

  it('rejects a task without a concurrency revision', () => {
    const withoutRevision = taskRecord();
    delete (withoutRevision as { revision?: number }).revision;

    expect(() => TaskRecordSchema.parse(withoutRevision)).toThrow(
      /revision/i,
    );
  });

  it('rejects completed status without acceptance gates', () => {
    expect(() =>
      TaskRecordSchema.parse({
        ...taskRecord(),
        status: 'completed',
        acceptanceGates: [],
      }),
    ).toThrow(/completed task requires at least one acceptance gate/i);
  });

  it('rejects completion when review is not approved', () => {
    expect(() =>
      TaskRecordSchema.parse({
        ...taskRecord(),
        status: 'completed',
        reviewStatus: 'pending',
      }),
    ).toThrow(/completed task requires approved review/i);
  });

  it('rejects a passed gate without evidence', () => {
    expect(() =>
      TaskRecordSchema.parse({
        ...taskRecord(),
        acceptanceGates: [
          {
            id: 'gate.tests',
            name: 'Persistence tests pass',
            kind: 'test',
            status: 'passed',
            evidence: null,
          },
        ],
      }),
    ).toThrow(/passed gate requires evidence/i);
  });

  it('rejects assignment without an Agent identity', () => {
    expect(() =>
      TaskRecordSchema.parse({
        ...taskRecord(),
        assignment: {
          agentId: null,
          source: 'scheduler',
          reason: null,
          assignedAt: null,
        },
      }),
    ).toThrow(/assigned task requires an Agent/i);
  });
});
