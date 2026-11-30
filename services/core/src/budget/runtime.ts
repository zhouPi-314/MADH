import {
  BudgetControllerStateSchema,
  type BudgetPolicy,
  type BudgetRequest,
  type BudgetReservation,
  type BudgetSummary,
  type BudgetUsage,
} from '@madh/contracts';

import {
  createBudgetController,
  type BudgetController,
} from './controller.js';
import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';

export const DEFAULT_BUDGET_POLICY: BudgetPolicy = {
  mode: 'automatic',
  totalTokens: 200_000,
  inputTokens: null,
  outputTokens: null,
  perCallTokens: 50_000,
  maxCalls: 100,
  maxRetries: 5,
  maxConcurrency: 4,
  maxDurationMs: 10 * 60 * 1_000,
  maxCostUsd: null,
  overLimit: 'block',
};

export interface BudgetRuntime {
  get(): BudgetController;
  replacePolicy(policy: BudgetPolicy): BudgetController;
  reserve(request: BudgetRequest): BudgetReservation;
  authorize(reservationId: string): BudgetReservation;
  settle(reservationId: string, usage: BudgetUsage): BudgetReservation;
  release(reservationId: string): BudgetReservation;
  summary(): BudgetSummary;
}

export function createBudgetRuntime(
  initialPolicy: BudgetPolicy = DEFAULT_BUDGET_POLICY,
): BudgetRuntime {
  let controller = createBudgetController(initialPolicy);
  return {
    get: () => controller,
    replacePolicy(policy) {
      controller = createBudgetController(policy);
      return controller;
    },
    reserve: (request) => controller.reserve(request),
    authorize: (id) => controller.authorize(id),
    settle: (id, usage) => controller.settle(id, usage),
    release: (id) => controller.release(id),
    summary: () => controller.summary(),
  };
}

export function createDurableBudgetRuntime(
  database: DatabaseHandle,
  defaultPolicy: BudgetPolicy = DEFAULT_BUDGET_POLICY,
): BudgetRuntime {
  migrate(database);
  const row = database
    .prepare('SELECT state_json FROM budget_state WHERE id = ?')
    .get('default') as { state_json: string } | undefined;
  let controller = row
    ? createBudgetController(defaultPolicy, {
        initialState: BudgetControllerStateSchema.parse(
          JSON.parse(row.state_json),
        ),
      })
    : createBudgetController(defaultPolicy);

  const save = () => {
    database
      .prepare(
        `INSERT INTO budget_state (id, state_json, updated_at)
         VALUES ('default', ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state_json = excluded.state_json,
           updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(controller.state()), new Date().toISOString());
  };
  if (!row) save();

  return {
    get: () => controller,
    replacePolicy(policy) {
      controller = createBudgetController(policy);
      save();
      return controller;
    },
    reserve(request) {
      const result = controller.reserve(request);
      save();
      return result;
    },
    authorize(id) {
      const result = controller.authorize(id);
      save();
      return result;
    },
    settle(id, usage) {
      const result = controller.settle(id, usage);
      save();
      return result;
    },
    release(id) {
      const result = controller.release(id);
      save();
      return result;
    },
    summary: () => controller.summary(),
  };
}
