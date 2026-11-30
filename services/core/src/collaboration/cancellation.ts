export interface CancellationDecision {
  acknowledged: boolean;
  detail: string;
}

export interface TaskCancellationController {
  cancel(taskId: string, reason: string): Promise<CancellationDecision>;
  pause?(taskId: string, reason: string): Promise<CancellationDecision>;
  resume?(taskId: string, reason: string): Promise<CancellationDecision>;
}

export type CancellationStatus =
  | 'acknowledged'
  | 'declined'
  | 'unsupported'
  | 'unconfirmed'
  | 'unavailable';

export interface CancellationResult {
  acknowledged: boolean;
  status: CancellationStatus;
  detail: string;
}

export interface CancellationCoordinator {
  register(taskId: string, controller: TaskCancellationController): void;
  unregister(taskId: string): void;
  cancel(
    taskId: string,
    reason: string,
    timeoutMs?: number,
  ): Promise<CancellationResult>;
  pause(
    taskId: string,
    reason: string,
    timeoutMs?: number,
  ): Promise<CancellationResult>;
  resume(
    taskId: string,
    reason: string,
    timeoutMs?: number,
  ): Promise<CancellationResult>;
  cancelAll(reason: string, timeoutMs?: number): Promise<CancellationResult[]>;
}

export function createCancellationCoordinator(): CancellationCoordinator {
  const controllers = new Map<string, TaskCancellationController>();

  const invoke = async (
    taskId: string,
    reason: string,
    operation: 'cancel' | 'pause' | 'resume',
    timeoutMs: number,
  ): Promise<CancellationResult> => {
    const controller = controllers.get(taskId);
    if (!controller) {
      return {
        acknowledged: false,
        status: 'unavailable',
        detail: 'No executor is registered for this task',
      };
    }
    const handler = controller[operation]?.bind(controller);
    if (!handler) {
      return {
        acknowledged: false,
        status: 'unsupported',
        detail: `The active executor does not support ${operation}`,
      };
    }

    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        handler(taskId, reason),
        new Promise<CancellationDecision>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${operation} timed out`)),
            timeoutMs,
          );
          timer.unref();
        }),
      ]);
      return result.acknowledged
        ? {
            acknowledged: true,
            status: 'acknowledged',
            detail: result.detail,
          }
        : {
            acknowledged: false,
            status: 'declined',
            detail: result.detail,
          };
    } catch (error) {
      return {
        acknowledged: false,
        status: 'unconfirmed',
        detail:
          error instanceof Error
            ? error.message
            : `${operation} delivery was not confirmed`,
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  };

  return {
    register(taskId, controller) {
      controllers.set(taskId, controller);
    },
    unregister(taskId) {
      controllers.delete(taskId);
    },
    async cancel(taskId, reason, timeoutMs = 3_000) {
      return invoke(taskId, reason, 'cancel', timeoutMs);
    },
    async pause(taskId, reason, timeoutMs = 3_000) {
      return invoke(taskId, reason, 'pause', timeoutMs);
    },
    async resume(taskId, reason, timeoutMs = 3_000) {
      return invoke(taskId, reason, 'resume', timeoutMs);
    },
    async cancelAll(reason, timeoutMs = 3_000) {
      return Promise.all(
        [...controllers.keys()].map((taskId) =>
          invoke(taskId, reason, 'cancel', timeoutMs),
        ),
      );
    },
  };
}
