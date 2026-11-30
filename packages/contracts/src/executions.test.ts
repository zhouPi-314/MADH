import { describe, expect, it } from 'vitest';

import {
  ExecutionEvidencePayloadSchema,
  ExecutionResultSchema,
} from './executions.js';

const at = '2026-11-29T02:00:00.000Z';

describe('ExecutionEvidencePayloadSchema', () => {
  it('accepts a signed-evidence payload with explicit trust and revisions', () => {
    expect(
      ExecutionEvidencePayloadSchema.parse({
        executionId: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'process.fixture',
        budgetReservationId: 'call.one',
        taskRevision: 4,
        startedAt: at,
        finishedAt: at,
        instructionDigest:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        outputDigest:
          'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        usage: {
          trust: 'unavailable',
          inputTokens: null,
          outputTokens: null,
          costUsd: null,
          durationMs: 1,
        },
        artifacts: ['artifact.one'],
        testResults: ['test.one'],
      }),
    ).toMatchObject({
      executionId: 'execution.one',
      taskRevision: 4,
      usage: { trust: 'unavailable' },
    });
  });

  it('rejects malformed digests', () => {
    expect(() =>
      ExecutionEvidencePayloadSchema.parse({
        executionId: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'process.fixture',
        budgetReservationId: 'call.one',
        taskRevision: 4,
        startedAt: at,
        finishedAt: at,
        instructionDigest: 'not-a-digest',
        outputDigest: null,
        usage: {
          trust: 'unavailable',
          inputTokens: null,
          outputTokens: null,
          costUsd: null,
          durationMs: 1,
        },
        artifacts: [],
        testResults: [],
      }),
    ).toThrow(/digest/i);
  });
});

describe('ExecutionResultSchema', () => {
  it('requires signed evidence for a completed execution', () => {
    expect(() =>
      ExecutionResultSchema.parse({
        id: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'process.fixture',
        status: 'completed',
        startedAt: at,
        finishedAt: at,
        taskRevision: 5,
        summary: 'Finished',
        artifacts: [],
        testResults: [],
        usage: null,
        errorCode: null,
        errorMessage: null,
        evidence: null,
      }),
    ).toThrow(/completed execution requires evidence/i);
  });
});
