import type {
  TaskRecord,
  TaskStatus,
} from '@madh/contracts';

export type TransitionFailureCode =
  | 'invalid_transition'
  | 'assignment_required'
  | 'acceptance_incomplete';

export type TransitionResult =
  | { ok: true }
  | {
      ok: false;
      code: TransitionFailureCode;
      message: string;
    };

const allowedTransitions: Readonly<
  Record<TaskStatus, ReadonlyArray<TaskStatus>>
> = {
  draft: ['planned', 'cancelled'],
  planned: ['ready', 'cancelled'],
  ready: ['assigned', 'running', 'cancelled', 'skipped'],
  assigned: ['ready', 'running', 'cancelled'],
  running: ['blocked', 'review', 'failed', 'cancelled'],
  blocked: ['ready', 'running', 'failed', 'cancelled'],
  review: ['running', 'completed', 'failed', 'cancelled'],
  failed: ['ready', 'cancelled'],
  completed: [],
  cancelled: [],
  skipped: [],
};

const terminalStatuses = new Set<TaskStatus>([
  'completed',
  'cancelled',
  'skipped',
]);

function label(status: TaskStatus): string {
  return `${status.charAt(0).toUpperCase()}${status.slice(1)}`;
}

export function validateTaskTransition(
  task: TaskRecord,
  target: TaskStatus,
): TransitionResult {
  if (terminalStatuses.has(task.status)) {
    return {
      ok: false,
      code: 'invalid_transition',
      message: `${label(task.status)} task is terminal`,
    };
  }

  if (!allowedTransitions[task.status].includes(target)) {
    return {
      ok: false,
      code: 'invalid_transition',
      message: `Invalid transition from ${task.status} to ${target}`,
    };
  }

  if (target === 'assigned' && task.assignment.agentId === null) {
    return {
      ok: false,
      code: 'assignment_required',
      message: 'Assigned status requires an Agent assignment',
    };
  }

  if (target === 'completed') {
    if (
      task.completion !== 1 ||
      task.acceptanceGates.length === 0 ||
      task.acceptanceGates.some((gate) => gate.status !== 'passed') ||
      task.reviewStatus !== 'approved'
    ) {
      return {
        ok: false,
        code: 'acceptance_incomplete',
        message:
          task.reviewStatus !== 'approved'
            ? 'Completion requires approved review'
            : task.acceptanceGates.length === 0
              ? 'Completion requires at least one acceptance gate'
              : 'Completion requires all acceptance gates to pass',
      };
    }
  }

  return { ok: true };
}
