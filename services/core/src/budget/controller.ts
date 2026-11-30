import {
  BudgetPolicySchema,
  BudgetControllerStateSchema,
  BudgetRequestSchema,
  BudgetReservationSchema,
  BudgetSummarySchema,
  BudgetUsageSchema,
  type BudgetPolicy,
  type BudgetControllerState,
  type BudgetRequest,
  type BudgetReservation,
  type BudgetSummary,
  type BudgetUsage,
} from '@madh/contracts';

export type BudgetErrorCode =
  | 'token_limit'
  | 'input_token_limit'
  | 'output_token_limit'
  | 'per_call_limit'
  | 'call_limit'
  | 'retry_limit'
  | 'concurrency_limit'
  | 'duration_limit'
  | 'cost_limit'
  | 'invalid_reservation'
  | 'duplicate_reservation';

export class BudgetError extends Error {
  constructor(
    public readonly code: BudgetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BudgetError';
  }
}

interface MutableReservation extends BudgetReservation {
  isRetry: boolean;
  requestedDurationMs: number;
}

export interface BudgetController {
  reserve(request: BudgetRequest): BudgetReservation;
  authorize(reservationId: string): BudgetReservation;
  settle(reservationId: string, usage: BudgetUsage): BudgetReservation;
  release(reservationId: string): BudgetReservation;
  summary(): BudgetSummary;
  state(): BudgetControllerState;
}

export function createBudgetController(
  inputPolicy: BudgetPolicy,
  options: {
    now?: () => Date;
    initialState?: BudgetControllerState;
  } = {},
): BudgetController {
  const initial = options.initialState
    ? BudgetControllerStateSchema.parse(options.initialState)
    : null;
  const policy = BudgetPolicySchema.parse(initial?.policy ?? inputPolicy);
  const now = options.now ?? (() => new Date());
  let reservations: Map<string, MutableReservation>;
  let usedActualTokens = initial?.usedActualTokens ?? 0;
  let usedEstimatedTokens = initial?.usedEstimatedTokens ?? 0;
  let unknownUsageRecords = initial?.unknownUsageRecords ?? 0;
  let calls = initial?.calls ?? 0;
  let retries = initial?.retries ?? 0;
  let activeCalls = initial?.activeCalls ?? 0;
  let actualCostUsd = initial?.actualCostUsd ?? 0;
  const restored = new Map(
    (initial?.reservations ?? []).map((reservation) => [
      reservation.id,
      reservation as MutableReservation,
    ]),
  );
  reservations = restored;

  const summary = () =>
    BudgetSummarySchema.parse({
      policy,
      usedActualTokens,
      usedEstimatedTokens,
      unknownUsageRecords,
      reservedTokens: [...reservations.values()]
        .filter((reservation) => reservation.status === 'reserved')
        .reduce((sum, reservation) => sum + reservation.estimatedTokens, 0),
      activeCalls,
      calls,
      retries,
      actualCostUsd,
    });

  const requireReservation = (id: string): MutableReservation => {
    const reservation = reservations.get(id);
    if (!reservation) {
      throw new BudgetError(
        'invalid_reservation',
        `Unknown reservation: ${id}`,
      );
    }
    return reservation;
  };

  const save = (reservation: MutableReservation): BudgetReservation => {
    const {
      isRetry: _isRetry,
      requestedDurationMs: _requestedDurationMs,
      ...publicReservation
    } = reservation;
    return BudgetReservationSchema.parse(publicReservation);
  };

  return {
    reserve(input) {
      const request = BudgetRequestSchema.parse(input);
      if (reservations.has(request.callId)) {
        throw new BudgetError(
          'duplicate_reservation',
          `Reservation already exists: ${request.callId}`,
        );
      }
      const estimatedTokens =
        request.estimatedInputTokens + request.estimatedOutputTokens;
      const current = summary();
      if (current.calls >= policy.maxCalls) {
        throw new BudgetError('call_limit', 'Call limit exceeded');
      }
      if (request.isRetry && current.retries >= policy.maxRetries) {
        throw new BudgetError('retry_limit', 'Retry limit exceeded');
      }
      if (estimatedTokens > policy.perCallTokens) {
        throw new BudgetError(
          'per_call_limit',
          'Per-call token limit exceeded',
        );
      }
      if (
        current.usedActualTokens +
          current.usedEstimatedTokens +
          current.reservedTokens +
          estimatedTokens >
        policy.totalTokens
      ) {
        throw new BudgetError('token_limit', 'Total token limit exceeded');
      }
      if (
        policy.inputTokens !== null &&
        request.estimatedInputTokens >
          policy.inputTokens - current.usedActualTokens
      ) {
        throw new BudgetError(
          'input_token_limit',
          'Input token limit exceeded',
        );
      }
      if (
        policy.outputTokens !== null &&
        request.estimatedOutputTokens >
          policy.outputTokens - current.usedEstimatedTokens
      ) {
        throw new BudgetError(
          'output_token_limit',
          'Output token limit exceeded',
        );
      }
      if (request.requestedDurationMs > policy.maxDurationMs) {
        throw new BudgetError(
          'duration_limit',
          'Execution duration limit exceeded',
        );
      }
      if (
        policy.maxCostUsd !== null &&
        request.estimatedCostUsd !== null &&
        current.actualCostUsd + request.estimatedCostUsd >
          policy.maxCostUsd
      ) {
        throw new BudgetError('cost_limit', 'Cost limit exceeded');
      }

      const reservation: MutableReservation = {
        id: request.callId,
        callId: request.callId,
        estimatedTokens,
        estimatedCostUsd: request.estimatedCostUsd,
        status: 'reserved',
        createdAt: now().toISOString(),
        authorizedAt: null,
        isRetry: request.isRetry,
        requestedDurationMs: request.requestedDurationMs,
      };
      reservations.set(reservation.id, reservation);
      return save(reservation);
    },

    authorize(reservationId) {
      const reservation = requireReservation(reservationId);
      if (reservation.status !== 'reserved') {
        throw new BudgetError(
          'invalid_reservation',
          `Reservation cannot be authorized from ${reservation.status}`,
        );
      }
      if (activeCalls >= policy.maxConcurrency) {
        throw new BudgetError(
          'concurrency_limit',
          'Concurrency limit exceeded',
        );
      }
      reservation.status = 'authorized';
      reservation.authorizedAt = now().toISOString();
      calls += 1;
      if (reservation.isRetry) {
        retries += 1;
      }
      activeCalls += 1;
      return save(reservation);
    },

    settle(reservationId, inputUsage) {
      const reservation = requireReservation(reservationId);
      if (reservation.status !== 'authorized') {
        throw new BudgetError(
          'invalid_reservation',
          'Only an authorized reservation can settle',
        );
      }
      const usage = BudgetUsageSchema.parse(inputUsage);
      if (usage.trust === 'actual') {
        usedActualTokens +=
          (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
        actualCostUsd += usage.costUsd ?? 0;
      } else if (usage.trust === 'estimated') {
        usedEstimatedTokens +=
          (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
      } else {
        unknownUsageRecords += 1;
      }
      reservation.status = 'settled';
      activeCalls -= 1;
      return save(reservation);
    },

    release(reservationId) {
      const reservation = requireReservation(reservationId);
      if (reservation.status === 'authorized') {
        activeCalls -= 1;
      }
      if (
        reservation.status !== 'reserved' &&
        reservation.status !== 'authorized'
      ) {
        throw new BudgetError(
          'invalid_reservation',
          `Reservation cannot be released from ${reservation.status}`,
        );
      }
      reservation.status = 'released';
      return save(reservation);
    },

    summary,

    state() {
      return BudgetControllerStateSchema.parse({
        policy,
        usedActualTokens,
        usedEstimatedTokens,
        unknownUsageRecords,
        calls,
        retries,
        activeCalls,
        actualCostUsd,
        reservations: [...reservations.values()],
      });
    },
  };
}

