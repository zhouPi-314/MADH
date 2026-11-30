import type { BudgetPolicy } from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import {
  BudgetError,
  createBudgetController,
} from './controller.js';

function policy(overrides: Partial<BudgetPolicy> = {}): BudgetPolicy {
  return {
    mode: 'manual',
    totalTokens: 100,
    inputTokens: null,
    outputTokens: null,
    perCallTokens: 60,
    maxCalls: 2,
    maxRetries: 0,
    maxConcurrency: 1,
    maxDurationMs: 10_000,
    maxCostUsd: null,
    overLimit: 'block',
    ...overrides,
  };
}

const now = () => new Date('2026-11-28T09:00:00.000Z');

describe('BudgetController', () => {
  it('reserves and authorizes without consuming usage before settlement', () => {
    const controller = createBudgetController(policy(), { now });
    const reservation = controller.reserve({
      callId: 'call.one',
      estimatedInputTokens: 20,
      estimatedOutputTokens: 10,
      estimatedCostUsd: null,
      requestedDurationMs: 1_000,
      isRetry: false,
    });
    expect(controller.summary().reservedTokens).toBe(30);
    expect(controller.authorize(reservation.id).status).toBe('authorized');
    expect(controller.summary()).toMatchObject({
      calls: 1,
      activeCalls: 1,
      usedActualTokens: 0,
    });
  });

  it('rejects duplicate authorization', () => {
    const controller = createBudgetController(policy(), { now });
    controller.reserve({
      callId: 'call.one',
      estimatedInputTokens: 10,
      estimatedOutputTokens: 10,
      estimatedCostUsd: null,
      requestedDurationMs: 1_000,
      isRetry: false,
    });
    controller.authorize('call.one');
    expect(() => controller.authorize('call.one')).toThrow(BudgetError);
  });

  it('blocks a reservation beyond the hard token limit', () => {
    const controller = createBudgetController(policy(), { now });
    expect(() =>
      controller.reserve({
        callId: 'call.large',
        estimatedInputTokens: 70,
        estimatedOutputTokens: 40,
        estimatedCostUsd: null,
        requestedDurationMs: 1_000,
        isRetry: false,
      }),
    ).toThrow(/token limit/i);
  });

  it('keeps estimated settlement separate from actual settlement', () => {
    const controller = createBudgetController(policy(), { now });
    controller.reserve({
      callId: 'call.one',
      estimatedInputTokens: 10,
      estimatedOutputTokens: 5,
      estimatedCostUsd: null,
      requestedDurationMs: 1_000,
      isRetry: false,
    });
    controller.authorize('call.one');
    controller.settle('call.one', {
      trust: 'estimated',
      inputTokens: 9,
      outputTokens: 4,
      costUsd: null,
      durationMs: 500,
    });
    expect(controller.summary()).toMatchObject({
      usedActualTokens: 0,
      usedEstimatedTokens: 13,
      activeCalls: 0,
    });
  });

  it('enforces concurrency and releases an authorized reservation', () => {
    const controller = createBudgetController(policy(), { now });
    for (const callId of ['call.one', 'call.two']) {
      controller.reserve({
        callId,
        estimatedInputTokens: 5,
        estimatedOutputTokens: 5,
        estimatedCostUsd: null,
        requestedDurationMs: 1_000,
        isRetry: false,
      });
    }
    controller.authorize('call.one');
    expect(() => controller.authorize('call.two')).toThrow(/concurrency/i);
    controller.release('call.one');
    expect(controller.authorize('call.two').status).toBe('authorized');
  });
});

