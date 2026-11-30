import { describe, expect, it } from 'vitest';

import {
  DecisionRecordSchema,
  DecisionOverrideRequestSchema,
  DecisionRequestSchema,
  DecisionTrainingSampleSchema,
} from './decisions.js';

const at = '2026-11-29T06:00:00.000Z';

const request = {
  projectId: 'project.madh',
  taskId: 'task.decision',
  question: 'Which implementation should proceed?',
  strategy: 'centralized',
  candidates: [
    {
      id: 'candidate.a',
      title: 'Plan A',
      description: 'Use the local queue.',
      evidenceScore: 85,
      risk: 30,
      estimatedCostUsd: null,
      estimatedDurationMs: 60_000,
    },
    {
      id: 'candidate.b',
      title: 'Plan B',
      description: 'Use a remote service.',
      evidenceScore: 70,
      risk: 55,
      estimatedCostUsd: 0.25,
      estimatedDurationMs: 30_000,
    },
  ],
  votes: [],
  constraints: {
    maxRisk: 80,
    maxCostUsd: null,
    maxDurationMs: null,
    votingMaxRounds: 3,
  },
} as const;

describe('DecisionRequestSchema', () => {
  it('accepts candidates, constraints, and explicit votes', () => {
    expect(
      DecisionRequestSchema.parse({
        ...request,
        votes: [
          {
            round: 1,
            agentId: 'agent.reviewer',
            candidateId: 'candidate.a',
            confidence: 0.8,
            rationale: 'Lower operational risk.',
          },
        ],
      }),
    ).toMatchObject({
      strategy: 'centralized',
      candidates: [
        { id: 'candidate.a' },
        { id: 'candidate.b' },
      ],
    });
  });

  it('rejects an evidence score outside the documented range', () => {
    expect(() =>
      DecisionRequestSchema.parse({
        ...request,
        candidates: [
          {
            ...request.candidates[0],
            evidenceScore: 101,
          },
        ],
      }),
    ).toThrow(/<=\s*100/i);
  });

  it('rejects duplicate candidate IDs', () => {
    expect(() =>
      DecisionRequestSchema.parse({
        ...request,
        candidates: [request.candidates[0], request.candidates[0]],
      }),
    ).toThrow(/candidate IDs must be unique/i);
  });
});

describe('DecisionRecordSchema', () => {
  it('preserves the machine result after a human override', () => {
    expect(
      DecisionRecordSchema.parse({
        id: 'decision.one',
        ...request,
        strategyUsed: 'centralized',
        strategyVersion: 'rule-v1',
        status: 'overridden',
        rounds: 0,
        result: {
          selectedCandidateId: 'candidate.a',
          score: 115,
          confidence: 0.7,
          rationale: 'Highest baseline score.',
          dissent: [],
          degradedToBaseline: false,
        },
        override: {
          selectedCandidateId: 'candidate.b',
          reason: 'Organizational constraint changed.',
          reviewer: 'local-user',
          createdAt: at,
        },
        createdAt: at,
      }),
    ).toMatchObject({
      status: 'overridden',
      result: { selectedCandidateId: 'candidate.a' },
      override: { selectedCandidateId: 'candidate.b' },
    });
  });
});

describe('DecisionOverrideRequestSchema', () => {
  it('rejects a blank human override reason', () => {
    expect(() =>
      DecisionOverrideRequestSchema.parse({
        selectedCandidateId: 'candidate.b',
        reason: '   ',
      }),
    ).toThrow(/too small|blank/i);
  });
});

describe('DecisionTrainingSampleSchema', () => {
  it('captures an offline label without claiming an online model', () => {
    expect(
      DecisionTrainingSampleSchema.parse({
        schemaVersion: '1.0',
        decisionId: 'decision.one',
        candidateId: 'candidate.a',
        features: {
          evidenceScore: 85,
          risk: 30,
          estimatedCostUsd: null,
          estimatedDurationMs: 60_000,
          agentReliability: 0.9,
        },
        label: {
          selected: true,
          success: true,
          observedDurationMs: 55_000,
          observedCostUsd: null,
        },
        capturedAt: at,
      }),
    ).toMatchObject({
      decisionId: 'decision.one',
      label: { selected: true, success: true },
    });
  });
});
