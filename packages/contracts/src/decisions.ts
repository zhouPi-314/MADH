import { z } from 'zod';

const Id = z.string().min(1).max(128);
const Timestamp = z.string().datetime({ offset: true });

export const DecisionStrategyNameSchema = z.enum([
  'centralized',
  'voting',
  'predictive',
  'adaptive',
]);

export const DecisionCandidateSchema = z
  .object({
    id: Id,
    title: z.string().trim().min(1).max(256),
    description: z.string().max(8_192),
    evidenceScore: z.number().int().min(0).max(100),
    risk: z.number().int().min(0).max(100),
    estimatedCostUsd: z.number().nonnegative().nullable(),
    estimatedDurationMs: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const DecisionVoteSchema = z
  .object({
    round: z.number().int().min(1).max(20),
    agentId: Id,
    candidateId: Id,
    confidence: z.number().min(0).max(1),
    rationale: z.string().trim().min(1).max(2_048),
  })
  .strict();

export const DecisionConstraintsSchema = z
  .object({
    maxRisk: z.number().int().min(0).max(100).nullable().default(null),
    maxCostUsd: z.number().nonnegative().nullable().default(null),
    maxDurationMs: z.number().int().nonnegative().nullable().default(null),
    votingMaxRounds: z.number().int().min(1).max(5).default(3),
  })
  .strict();

export const DecisionRequestSchema = z
  .object({
    projectId: Id.nullable().default(null),
    taskId: Id.nullable().default(null),
    question: z.string().trim().min(1).max(4_096),
    strategy: DecisionStrategyNameSchema,
    candidates: z.array(DecisionCandidateSchema).min(1).max(256),
    votes: z.array(DecisionVoteSchema).max(2_000).default([]),
    constraints: DecisionConstraintsSchema.default({
      maxRisk: null,
      maxCostUsd: null,
      maxDurationMs: null,
      votingMaxRounds: 3,
    }),
  })
  .strict()
  .superRefine((value, context) => {
    const candidateIds = value.candidates.map((candidate) => candidate.id);
    if (new Set(candidateIds).size !== candidateIds.length) {
      context.addIssue({
        code: 'custom',
        path: ['candidates'],
        message: 'candidate IDs must be unique',
      });
    }
  });

export const DecisionMetricSchema = z
  .object({
    candidateId: Id,
    evidenceScore: z.number().int().min(0).max(100),
    risk: z.number().int().min(0).max(100),
    estimatedCostUsd: z.number().nonnegative().nullable(),
    estimatedDurationMs: z.number().int().nonnegative().nullable(),
    baselineScore: z.number(),
    voteWeight: z.number().nonnegative(),
    eligible: z.boolean(),
    reasons: z.array(z.string().min(1).max(1_024)).max(64),
  })
  .strict();

export const DecisionResultSchema = z
  .object({
    selectedCandidateId: Id.nullable(),
    score: z.number(),
    confidence: z.number().min(0).max(1),
    rationale: z.string().min(1).max(8_192),
    dissent: z.array(DecisionVoteSchema).max(2_000),
    degradedToBaseline: z.boolean(),
    modelStatus: z.enum(['not_applicable', 'untrained']).default(
      'not_applicable',
    ),
    metrics: z.array(DecisionMetricSchema).max(256).default([]),
  })
  .strict();

export const DecisionOverrideSchema = z
  .object({
    selectedCandidateId: Id.nullable(),
    reason: z.string().trim().min(1).max(2_048),
    reviewer: z.literal('local-user'),
    createdAt: Timestamp,
  })
  .strict();

export const DecisionOverrideRequestSchema = z
  .object({
    selectedCandidateId: Id.nullable(),
    reason: z.string().trim().min(1).max(2_048),
  })
  .strict();

export const DecisionRecordSchema = z
  .object({
    id: Id,
    projectId: Id.nullable(),
    taskId: Id.nullable(),
    question: z.string().min(1).max(4_096),
    strategy: DecisionStrategyNameSchema,
    strategyUsed: DecisionStrategyNameSchema,
    strategyVersion: z.string().min(1).max(128),
    candidates: z.array(DecisionCandidateSchema).min(1).max(256),
    votes: z.array(DecisionVoteSchema).max(2_000),
    constraints: DecisionConstraintsSchema,
    rounds: z.number().int().nonnegative().max(5),
    result: DecisionResultSchema,
    status: z.enum(['active', 'overridden']),
    override: DecisionOverrideSchema.nullable(),
    createdAt: Timestamp,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status === 'overridden' && value.override === null) {
      context.addIssue({
        code: 'custom',
        path: ['override'],
        message: 'overridden decision requires a human override',
      });
    }
    if (value.status === 'active' && value.override !== null) {
      context.addIssue({
        code: 'custom',
        path: ['override'],
        message: 'active decision cannot contain an override',
      });
    }
  });

export const DecisionTrainingSampleSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    decisionId: Id,
    candidateId: Id,
    features: z
      .object({
        evidenceScore: z.number().int().min(0).max(100),
        risk: z.number().int().min(0).max(100),
        estimatedCostUsd: z.number().nonnegative().nullable(),
        estimatedDurationMs: z.number().int().nonnegative().nullable(),
        agentReliability: z.number().min(0).max(1).nullable(),
      })
      .strict(),
    label: z
      .object({
        selected: z.boolean(),
        success: z.boolean().nullable(),
        observedDurationMs: z.number().int().nonnegative().nullable(),
        observedCostUsd: z.number().nonnegative().nullable(),
      })
      .strict(),
    capturedAt: Timestamp,
  })
  .strict();

export type DecisionStrategyName = z.infer<
  typeof DecisionStrategyNameSchema
>;
export type DecisionCandidate = z.infer<typeof DecisionCandidateSchema>;
export type DecisionVote = z.infer<typeof DecisionVoteSchema>;
export type DecisionConstraints = z.infer<typeof DecisionConstraintsSchema>;
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;
export type DecisionMetric = z.infer<typeof DecisionMetricSchema>;
export type DecisionResult = z.infer<typeof DecisionResultSchema>;
export type DecisionOverride = z.infer<typeof DecisionOverrideSchema>;
export type DecisionOverrideRequest = z.infer<
  typeof DecisionOverrideRequestSchema
>;
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;
export type DecisionTrainingSample = z.infer<
  typeof DecisionTrainingSampleSchema
>;
