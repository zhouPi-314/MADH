import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import {
  DEFAULT_BUDGET_POLICY,
  createDurableBudgetRuntime,
} from './runtime.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('durable budget runtime', () => {
  it('restores policy, usage, and reservations after reopening', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'madh-budget-'));
    directories.push(directory);
    const firstDatabase = openDatabase(directory);
    const first = createDurableBudgetRuntime(firstDatabase);
    first.replacePolicy({
      ...DEFAULT_BUDGET_POLICY,
      totalTokens: 100,
      perCallTokens: 60,
      maxCalls: 2,
      maxConcurrency: 1,
    });
    first.reserve({
      callId: 'call.one',
      estimatedInputTokens: 20,
      estimatedOutputTokens: 10,
      estimatedCostUsd: null,
      requestedDurationMs: 1_000,
      isRetry: false,
    });
    first.authorize('call.one');
    first.settle('call.one', {
      trust: 'actual',
      inputTokens: 18,
      outputTokens: 8,
      costUsd: null,
      durationMs: 500,
    });
    firstDatabase.close();

    const secondDatabase = openDatabase(directory);
    const second = createDurableBudgetRuntime(secondDatabase);
    expect(second.summary()).toMatchObject({
      usedActualTokens: 26,
      usedEstimatedTokens: 0,
      calls: 1,
      activeCalls: 0,
      policy: { totalTokens: 100 },
    });
    secondDatabase.close();
  });
});
