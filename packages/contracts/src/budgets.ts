import { z } from 'zod';

const NonNegativeInteger = z.number().int().nonnegative();
const PositiveInteger = z.number().int().positive();

export const BudgetModeSchema = z.enum([
  'automatic',
  'selected_agent',
  'manual',
]);

export const BudgetOverLimitSchema = z.enum([
  'block',
  'pause',
  'degrade',
  'compress',
  'soft_limit',
]);

export const BudgetPolicySchema = z
  .object({
    mode: BudgetModeSchema,
    totalTokens: PositiveInteger,
    inputTokens: PositiveInteger.nullable(),
    outputTokens: PositiveInteger.nullable(),
    perCallTokens: PositiveInteger,
    maxCalls: PositiveInteger,
    maxRetries: NonNegativeInteger,
    maxConcurrency: PositiveInteger,
    maxDurationMs: PositiveInteger,
    maxCostUsd: z.number().nonnegative().nullable(),
    overLimit: BudgetOverLimitSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.inputTokens !== null &&
      value.outputTokens !== null &&
      value.inputTokens + value.outputTokens !== value.totalTokens
    ) {
      context.addIssue({
        code: 'custom',
        path: ['totalTokens'],
        message: 'input and output token limits must equal totalTokens',
      });
    }
  });

export const BudgetRequestSchema = z
  .object({
    callId: z.string().min(1).max(128),
    estimatedInputTokens: NonNegativeInteger,
    estimatedOutputTokens: NonNegativeInteger,
    estimatedCostUsd: z.number().nonnegative().nullable(),
    requestedDurationMs: PositiveInteger,
    isRetry: z.boolean().default(false),
  })
  .strict();

export const BudgetReservationSchema = z
  .object({
    id: z.string().min(1).max(128),
    callId: z.string().min(1).max(128),
    estimatedTokens: NonNegativeInteger,
    estimatedCostUsd: z.number().nonnegative().nullable(),
    status: z.enum(['reserved', 'authorized', 'settled', 'released']),
    createdAt: z.string().datetime({ offset: true }),
    authorizedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export const BudgetUsageSchema = z
  .object({
    trust: z.enum(['actual', 'estimated', 'unavailable']),
    inputTokens: NonNegativeInteger.nullable(),
    outputTokens: NonNegativeInteger.nullable(),
    costUsd: z.number().nonnegative().nullable(),
    durationMs: NonNegativeInteger,
  })
  .strict();

export const BudgetSummarySchema = z
  .object({
    policy: BudgetPolicySchema,
    usedActualTokens: NonNegativeInteger,
    usedEstimatedTokens: NonNegativeInteger,
    unknownUsageRecords: NonNegativeInteger,
    reservedTokens: NonNegativeInteger,
    activeCalls: NonNegativeInteger,
    calls: NonNegativeInteger,
    retries: NonNegativeInteger,
    actualCostUsd: z.number().nonnegative(),
  })
  .strict();

export const BudgetControllerStateSchema = z
  .object({
    policy: BudgetPolicySchema,
    usedActualTokens: NonNegativeInteger,
    usedEstimatedTokens: NonNegativeInteger,
    unknownUsageRecords: NonNegativeInteger,
    calls: NonNegativeInteger,
    retries: NonNegativeInteger,
    activeCalls: NonNegativeInteger,
    actualCostUsd: z.number().nonnegative(),
    reservations: z
      .array(
        BudgetReservationSchema.extend({
          isRetry: z.boolean(),
          requestedDurationMs: PositiveInteger,
        }),
      )
      .max(10_000),
  })
  .strict();

export type BudgetPolicy = z.infer<typeof BudgetPolicySchema>;
export type BudgetRequest = z.infer<typeof BudgetRequestSchema>;
export type BudgetReservation = z.infer<typeof BudgetReservationSchema>;
export type BudgetUsage = z.infer<typeof BudgetUsageSchema>;
export type BudgetSummary = z.infer<typeof BudgetSummarySchema>;
export type BudgetControllerState = z.infer<
  typeof BudgetControllerStateSchema
>;

