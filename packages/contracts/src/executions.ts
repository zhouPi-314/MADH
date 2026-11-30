import { z } from 'zod';

import { BudgetUsageSchema } from './budgets.js';

const Id = z.string().min(1).max(128);
const Timestamp = z.string().datetime({ offset: true });
const Digest = z.string().regex(/^[a-f0-9]{64}$/u, 'digest must be sha256 hex');
const NonNegativeInteger = z.number().int().nonnegative();
const ShortText = z.string().max(4_096);

export const ExecutionStatusSchema = z.enum([
  'running',
  'completed',
  'failed',
  'cancelled',
]);

export const ExecutionStartRequestSchema = z
  .object({
    expectedRevision: NonNegativeInteger,
    instruction: z.string().trim().min(1).max(32 * 1024),
    estimatedInputTokens: NonNegativeInteger.default(1_000),
    estimatedOutputTokens: NonNegativeInteger.default(1_000),
    estimatedCostUsd: z.number().nonnegative().nullable().default(null),
    requestedDurationMs: z
      .number()
      .int()
      .positive()
      .max(24 * 60 * 60 * 1_000)
      .default(5 * 60 * 1_000),
    isRetry: z.boolean().default(false),
  })
  .strict();

export const ExecutionEvidencePayloadSchema = z
  .object({
    executionId: Id,
    projectId: Id,
    taskId: Id,
    agentId: Id,
    adapterId: Id,
    budgetReservationId: Id,
    taskRevision: NonNegativeInteger,
    startedAt: Timestamp,
    finishedAt: Timestamp,
    instructionDigest: Digest,
    outputDigest: Digest.nullable(),
    usage: BudgetUsageSchema,
    artifacts: z.array(ShortText).max(256),
    testResults: z.array(ShortText).max(256),
  })
  .strict();

export const ExecutionEvidenceEnvelopeSchema = z
  .object({
    algorithm: z.literal('hmac-sha256'),
    keyId: z.string().min(1).max(128),
    payload: ExecutionEvidencePayloadSchema,
    signature: Digest,
  })
  .strict();

export const ExecutionResultSchema = z
  .object({
    id: Id,
    projectId: Id,
    taskId: Id,
    agentId: Id,
    adapterId: Id,
    status: ExecutionStatusSchema,
    startedAt: Timestamp,
    finishedAt: Timestamp.nullable(),
    taskRevision: NonNegativeInteger,
    summary: z.string().max(16 * 1024),
    artifacts: z.array(ShortText).max(256),
    testResults: z.array(ShortText).max(256),
    usage: BudgetUsageSchema.nullable(),
    errorCode: z.string().min(1).max(128).nullable(),
    errorMessage: z.string().max(4_096).nullable(),
    evidence: ExecutionEvidenceEnvelopeSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status === 'running' && value.finishedAt !== null) {
      context.addIssue({
        code: 'custom',
        path: ['finishedAt'],
        message: 'running execution cannot have a finish time',
      });
    }
    if (value.status !== 'running' && value.finishedAt === null) {
      context.addIssue({
        code: 'custom',
        path: ['finishedAt'],
        message: 'finished execution requires a finish time',
      });
    }
    if (value.status === 'completed' && value.evidence === null) {
      context.addIssue({
        code: 'custom',
        path: ['evidence'],
        message: 'completed execution requires evidence',
      });
    }
    if (value.status === 'failed' && value.errorCode === null) {
      context.addIssue({
        code: 'custom',
        path: ['errorCode'],
        message: 'failed execution requires an error code',
      });
    }
  });

export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>;
export type ExecutionStartRequest = z.infer<
  typeof ExecutionStartRequestSchema
>;
export type ExecutionEvidencePayload = z.infer<
  typeof ExecutionEvidencePayloadSchema
>;
export type ExecutionEvidenceEnvelope = z.infer<
  typeof ExecutionEvidenceEnvelopeSchema
>;
export type ExecutionResult = z.infer<typeof ExecutionResultSchema>;
