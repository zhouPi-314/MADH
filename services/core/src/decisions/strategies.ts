import {
  DecisionRequestSchema,
  type DecisionCandidate,
  type DecisionMetric,
  type DecisionRequest,
  type DecisionVote,
  type DecisionStrategyName,
} from '@madh/contracts';

export const DECISION_STRATEGY_VERSION = 'rule-v1';

export class DecisionStrategyError extends Error {
  constructor(
    public readonly code:
      | 'no_eligible_candidate'
      | 'invalid_vote'
      | 'duplicate_vote'
      | 'votes_required'
      | 'invalid_strategy',
    message: string,
  ) {
    super(message);
    this.name = 'DecisionStrategyError';
  }
}

export interface DecisionEvaluation {
  strategyUsed: DecisionStrategyName;
  strategyVersion: string;
  selectedCandidateId: string;
  score: number;
  confidence: number;
  rationale: string;
  dissent: DecisionVote[];
  rounds: number;
  degradedToBaseline: boolean;
  modelStatus: 'not_applicable' | 'untrained';
  metrics: DecisionMetric[];
}

interface ScoredCandidate {
  candidate: DecisionCandidate;
  eligible: boolean;
  baselineScore: number;
  voteWeight: number;
  reasons: string[];
}

function baselineScore(candidate: DecisionCandidate): number {
  const costPenalty = candidate.estimatedCostUsd ?? 0;
  const durationPenalty =
    candidate.estimatedDurationMs === null
      ? 0
      : candidate.estimatedDurationMs / 60_000;
  return Number(
    (
      candidate.evidenceScore * 2 -
      candidate.risk -
      costPenalty * 10 -
      durationPenalty * 0.2
    ).toFixed(3),
  );
}

function scoreCandidates(
  request: DecisionRequest,
  voteWeights = new Map<string, number>(),
): ScoredCandidate[] {
  const candidateIds = new Set(
    request.candidates.map((candidate) => candidate.id),
  );
  const seenVotes = new Set<string>();
  for (const vote of request.votes) {
    if (!candidateIds.has(vote.candidateId)) {
      throw new DecisionStrategyError(
        'invalid_vote',
        `Vote references an unknown candidate: ${vote.candidateId}`,
      );
    }
    const key = `${vote.round}\u0000${vote.agentId}`;
    if (seenVotes.has(key)) {
      throw new DecisionStrategyError(
        'duplicate_vote',
        `Duplicate vote by ${vote.agentId} in round ${vote.round}`,
      );
    }
    seenVotes.add(key);
  }

  return request.candidates.map((candidate) => {
    const reasons = [
      `evidence ${candidate.evidenceScore} × 2`,
      `risk ${candidate.risk} penalty`,
    ];
    let eligible = true;
    const constraints = request.constraints;
    if (
      constraints.maxRisk !== null &&
      candidate.risk > constraints.maxRisk
    ) {
      eligible = false;
      reasons.push(`excluded: risk exceeds ${constraints.maxRisk}`);
    }
    if (
      constraints.maxCostUsd !== null &&
      candidate.estimatedCostUsd !== null &&
      candidate.estimatedCostUsd > constraints.maxCostUsd
    ) {
      eligible = false;
      reasons.push(`excluded: cost exceeds ${constraints.maxCostUsd}`);
    }
    if (
      constraints.maxDurationMs !== null &&
      candidate.estimatedDurationMs !== null &&
      candidate.estimatedDurationMs > constraints.maxDurationMs
    ) {
      eligible = false;
      reasons.push(
        `excluded: duration exceeds ${constraints.maxDurationMs}ms`,
      );
    }
    if (candidate.estimatedCostUsd === null) {
      reasons.push('cost unknown');
    }
    if (candidate.estimatedDurationMs === null) {
      reasons.push('duration unknown');
    }
    return {
      candidate,
      eligible,
      baselineScore: baselineScore(candidate),
      voteWeight: voteWeights.get(candidate.id) ?? 0,
      reasons,
    };
  });
}

function eligibleOrThrow(scored: ScoredCandidate[]): ScoredCandidate[] {
  const eligible = scored.filter((item) => item.eligible);
  if (eligible.length === 0) {
    throw new DecisionStrategyError(
      'no_eligible_candidate',
      'No candidate satisfies the hard decision constraints',
    );
  }
  return eligible;
}

function metrics(scored: ScoredCandidate[]): DecisionMetric[] {
  return scored.map((item) => ({
    candidateId: item.candidate.id,
    evidenceScore: item.candidate.evidenceScore,
    risk: item.candidate.risk,
    estimatedCostUsd: item.candidate.estimatedCostUsd,
    estimatedDurationMs: item.candidate.estimatedDurationMs,
    baselineScore: item.baselineScore,
    voteWeight: item.voteWeight,
    eligible: item.eligible,
    reasons: item.reasons,
  }));
}

function centralized(request: DecisionRequest): DecisionEvaluation {
  const scored = scoreCandidates(request);
  const eligible = eligibleOrThrow(scored);
  const ranked = eligible
    .slice()
    .sort(
      (left, right) =>
        right.baselineScore - left.baselineScore ||
        left.candidate.id.localeCompare(right.candidate.id),
    );
  const selected = ranked[0]!;
  const runnerUp = ranked[1];
  const gap = runnerUp
    ? selected.baselineScore - runnerUp.baselineScore
    : selected.baselineScore;
  return {
    strategyUsed: 'centralized',
    strategyVersion: DECISION_STRATEGY_VERSION,
    selectedCandidateId: selected.candidate.id,
    score: selected.baselineScore,
    confidence: Math.max(0, Math.min(0.95, 0.55 + gap / 200)),
    rationale: `Selected ${selected.candidate.id} by rule baseline score ${selected.baselineScore}; evidence, risk, known cost, and known duration were evaluated deterministically.`,
    dissent: [],
    rounds: 0,
    degradedToBaseline: false,
    modelStatus: 'not_applicable',
    metrics: metrics(scored),
  };
}

function voting(request: DecisionRequest): DecisionEvaluation {
  if (request.votes.length === 0) {
    throw new DecisionStrategyError(
      'votes_required',
      'Voting requires at least one submitted vote',
    );
  }
  const latestRound = Math.max(
    ...request.votes.map((vote) => vote.round),
  );
  const rounds = Math.min(
    latestRound,
    request.constraints.votingMaxRounds,
  );
  if (rounds < 1) {
    throw new DecisionStrategyError(
      'votes_required',
      'No vote falls within the configured round limit',
    );
  }
  const activeVotes = request.votes.filter(
    (vote) => vote.round === rounds,
  );
  if (activeVotes.length === 0) {
    throw new DecisionStrategyError(
      'votes_required',
      'The latest allowed voting round has no votes',
    );
  }
  const weights = new Map<string, number>();
  for (const vote of activeVotes) {
    weights.set(
      vote.candidateId,
      (weights.get(vote.candidateId) ?? 0) + vote.confidence,
    );
  }
  const scored = scoreCandidates(request, weights);
  const eligible = eligibleOrThrow(scored);
  const ranked = eligible
    .slice()
    .sort(
      (left, right) =>
        right.voteWeight - left.voteWeight ||
        right.baselineScore - left.baselineScore ||
        left.candidate.id.localeCompare(right.candidate.id),
    );
  const selected = ranked[0]!;
  const totalWeight = activeVotes.reduce(
    (sum, vote) => sum + vote.confidence,
    0,
  );
  return {
    strategyUsed: 'voting',
    strategyVersion: DECISION_STRATEGY_VERSION,
    selectedCandidateId: selected.candidate.id,
    score: selected.voteWeight,
    confidence:
      totalWeight === 0 ? 0 : Math.min(1, selected.voteWeight / totalWeight),
    rationale: `Selected ${selected.candidate.id} in voting round ${rounds} from ${activeVotes.length} confidence-weighted votes; ties fall back to the rule baseline and candidate ID.`,
    dissent: activeVotes.filter(
      (vote) => vote.candidateId !== selected.candidate.id,
    ),
    rounds,
    degradedToBaseline: false,
    modelStatus: 'not_applicable',
    metrics: metrics(scored),
  };
}

function predictive(request: DecisionRequest): DecisionEvaluation {
  const baseline = centralized(request);
  return {
    ...baseline,
    strategyUsed: 'predictive',
    rationale: `No trained model is available, so predictive mode degraded to the rule baseline. ${baseline.rationale}`,
    degradedToBaseline: true,
    modelStatus: 'untrained',
  };
}

function adaptive(request: DecisionRequest): DecisionEvaluation {
  const highestRisk = Math.max(
    ...request.candidates.map((candidate) => candidate.risk),
  );
  if (highestRisk >= 70) {
    const result = centralized(request);
    return {
      ...result,
      rationale: `Adaptive route selected centralized authority because this is a high-risk decision. ${result.rationale}`,
    };
  }
  if (request.votes.length >= 3) {
    const result = voting(request);
    return {
      ...result,
      rationale: `Adaptive route selected voting because at least three submitted votes are available. ${result.rationale}`,
    };
  }
  const result = centralized(request);
  return {
    ...result,
    rationale: `Adaptive route selected centralized rules because risk is below the voting threshold and fewer than three votes were supplied. ${result.rationale}`,
  };
}

export function evaluateDecision(input: DecisionRequest): DecisionEvaluation {
  const request = DecisionRequestSchema.parse(input);
  if (request.strategy === 'centralized') {
    return centralized(request);
  }
  if (request.strategy === 'voting') {
    return voting(request);
  }
  if (request.strategy === 'predictive') {
    return predictive(request);
  }
  if (request.strategy === 'adaptive') {
    return adaptive(request);
  }
  throw new DecisionStrategyError(
    'invalid_strategy',
    `Unsupported decision strategy: ${String(request.strategy)}`,
  );
}
