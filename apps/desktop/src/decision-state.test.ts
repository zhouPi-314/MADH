import { describe, expect, it } from 'vitest';

import { buildDecisionVotes } from './decision-state.js';

describe('buildDecisionVotes', () => {
  it('drops incomplete votes and clamps confidence', () => {
    expect(
      buildDecisionVotes([
        {
          agentId: 'agent.one',
          candidateId: 'candidate.a',
          confidence: 1.4,
          rationale: ' Evidence supports A. ',
        },
        {
          agentId: '',
          candidateId: 'candidate.b',
          confidence: 0.5,
          rationale: 'Missing Agent.',
        },
      ]),
    ).toEqual([
      {
        round: 1,
        agentId: 'agent.one',
        candidateId: 'candidate.a',
        confidence: 1,
        rationale: 'Evidence supports A.',
      },
    ]);
  });
});
