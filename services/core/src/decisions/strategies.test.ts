import { describe, expect, it } from 'vitest';

import {
  DecisionStrategyError,
  evaluateDecision,
} from './strategies.js';

const baseInput = {
  projectId: 'project.madh',
  taskId: 'task.decision',
  question: 'Which option?',
  strategy: 'centralized' as const,
  constraints: {
    maxRisk: 80,
    maxCostUsd: null,
    maxDurationMs: null,
    votingMaxRounds: 3,
  },
  candidates: [
    {
      id: 'candidate.a',
      title: 'A',
      description: '',
      evidenceScore: 90,
      risk: 20,
      estimatedCostUsd: null,
      estimatedDurationMs: 60_000,
    },
    {
      id: 'candidate.b',
      title: 'B',
      description: '',
      evidenceScore: 95,
      risk: 70,
      estimatedCostUsd: null,
      estimatedDurationMs: 90_000,
    },
  ],
  votes: [],
};

describe('centralized decision strategy', () => {
  it('selects the highest evidence-minus-risk candidate with reasons', () => {
    const result = evaluateDecision(baseInput);

    expect(result).toMatchObject({
      strategyUsed: 'centralized',
      selectedCandidateId: 'candidate.a',
      degradedToBaseline: false,
    });
    expect(result.rationale).toMatch(/baseline score/i);
    expect(result.metrics.map((metric) => metric.candidateId)).toEqual(
      expect.arrayContaining(['candidate.a', 'candidate.b']),
    );
  });

  it('returns a typed error when constraints remove every candidate', () => {
    expect(() =>
      evaluateDecision({
        ...baseInput,
        constraints: {
          ...baseInput.constraints,
          maxRisk: 10,
        },
      }),
    ).toThrow(DecisionStrategyError);
  });
});

describe('voting decision strategy', () => {
  it('uses the latest allowed round and records dissent', () => {
    const result = evaluateDecision({
      ...baseInput,
      strategy: 'voting',
      votes: [
        {
          round: 1,
          agentId: 'agent.one',
          candidateId: 'candidate.b',
          confidence: 1,
          rationale: 'Round one',
        },
        {
          round: 2,
          agentId: 'agent.one',
          candidateId: 'candidate.a',
          confidence: 0.9,
          rationale: 'Changed after evidence',
        },
        {
          round: 2,
          agentId: 'agent.two',
          candidateId: 'candidate.a',
          confidence: 0.8,
          rationale: 'Evidence is stronger',
        },
      ],
    });

    expect(result).toMatchObject({
      strategyUsed: 'voting',
      selectedCandidateId: 'candidate.a',
      rounds: 2,
    });
    expect(result.dissent.map((vote) => vote.agentId)).not.toContain(
      'agent.one',
    );
  });

  it('rejects duplicate votes by one Agent in the same round', () => {
    expect(() =>
      evaluateDecision({
        ...baseInput,
        strategy: 'voting',
        votes: [
          {
            round: 1,
            agentId: 'agent.one',
            candidateId: 'candidate.a',
            confidence: 1,
            rationale: 'First',
          },
          {
            round: 1,
            agentId: 'agent.one',
            candidateId: 'candidate.b',
            confidence: 1,
            rationale: 'Duplicate',
          },
        ],
      }),
    ).toThrow(/duplicate vote/i);
  });
});

describe('predictive and adaptive strategies', () => {
  it('explicitly degrades predictive selection to the untrained baseline', () => {
    const result = evaluateDecision({
      ...baseInput,
      strategy: 'predictive',
    });

    expect(result).toMatchObject({
      strategyUsed: 'predictive',
      degradedToBaseline: true,
      modelStatus: 'untrained',
    });
    expect(result.rationale).toMatch(/no trained model/i);
  });

  it('routes high-risk decisions to centralized authority', () => {
    const result = evaluateDecision({
      ...baseInput,
      strategy: 'adaptive',
      candidates: [
        {
          ...baseInput.candidates[0],
          risk: 75,
        },
        baseInput.candidates[1],
      ],
    });

    expect(result.strategyUsed).toBe('centralized');
    expect(result.rationale).toMatch(/high-risk/i);
  });

  it('routes decisions with at least three votes to bounded voting', () => {
    const result = evaluateDecision({
      ...baseInput,
      strategy: 'adaptive',
      candidates: [
        baseInput.candidates[0],
        {
          ...baseInput.candidates[1],
          risk: 60,
        },
      ],
      votes: [
        {
          round: 1,
          agentId: 'agent.one',
          candidateId: 'candidate.a',
          confidence: 1,
          rationale: 'A',
        },
        {
          round: 1,
          agentId: 'agent.two',
          candidateId: 'candidate.a',
          confidence: 1,
          rationale: 'A',
        },
        {
          round: 1,
          agentId: 'agent.three',
          candidateId: 'candidate.b',
          confidence: 1,
          rationale: 'B',
        },
      ],
    });

    expect(result.strategyUsed).toBe('voting');
    expect(result.rationale).toMatch(/three submitted votes/i);
  });
});
