import { describe, expect, it } from 'vitest';

import {
  BudgetPolicySchema,
  BudgetUsageSchema,
} from './budgets.js';

describe('BudgetPolicySchema', () => {
  it('accepts explicit hard limits', () => {
    expect(
      BudgetPolicySchema.parse({
        mode: 'manual',
        totalTokens: 10000,
        inputTokens: 7000,
        outputTokens: 3000,
        perCallTokens: 4000,
        maxCalls: 10,
        maxRetries: 2,
        maxConcurrency: 2,
        maxDurationMs: 60000,
        maxCostUsd: null,
        overLimit: 'block',
      }),
    ).toMatchObject({ totalTokens: 10000, maxConcurrency: 2 });
  });
});

describe('BudgetUsageSchema', () => {
  it('keeps unavailable usage explicit', () => {
    expect(
      BudgetUsageSchema.parse({
        trust: 'unavailable',
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        durationMs: 1200,
      }),
    ).toMatchObject({ trust: 'unavailable', inputTokens: null });
  });
});

