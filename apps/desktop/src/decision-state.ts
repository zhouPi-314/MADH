import type { DecisionVote } from '@madh/contracts';

export interface DecisionVoteDraft {
  agentId: string;
  candidateId: string;
  confidence: number;
  rationale: string;
}

export function buildDecisionVotes(
  drafts: ReadonlyArray<DecisionVoteDraft>,
): DecisionVote[] {
  return drafts
    .filter(
      (vote) =>
        vote.agentId.length > 0 &&
        vote.candidateId.length > 0 &&
        vote.rationale.trim().length > 0,
    )
    .map((vote) => ({
      round: 1,
      agentId: vote.agentId,
      candidateId: vote.candidateId,
      confidence: Math.max(0, Math.min(1, vote.confidence)),
      rationale: vote.rationale.trim(),
    }));
}
