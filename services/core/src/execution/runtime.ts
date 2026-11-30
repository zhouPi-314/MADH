import { createHash, randomUUID } from 'node:crypto';

import {
  ExecutionEvidencePayloadSchema,
  ExecutionResultSchema,
  type AgentRecord,
  type BudgetRequest,
  type BudgetUsage,
  type ExecutionResult,
  type TaskRecord,
} from '@madh/contracts';

import {
  BudgetError,
  type BudgetErrorCode,
} from '../budget/controller.js';
import type { BudgetRuntime } from '../budget/runtime.js';
import type { CancellationCoordinator } from '../collaboration/cancellation.js';
import {
  TaskRevisionConflictError,
  type TaskRegistryStore,
} from '../tasks/registry.js';
import type { TransitionFailureCode } from '../tasks/state-machine.js';
import { validateTaskTransition } from '../tasks/state-machine.js';
import {
  canonicalJson,
  type ExecutionEvidenceSigner,
} from './evidence.js';
import type { ExecutionStore } from './store.js';
import type { TaskExecutionAuthorization } from '../agents/authorization.js';

export interface AgentExecutionRequest {
  executionId: string;
  projectId: string;
  taskId: string;
  agentId: string;
  adapterId: string;
  instruction: string;
  workspaceRoot: string;
  sandbox: AgentExecutionSandbox;
  signal: AbortSignal;
  onControl?: (control: AgentExecutionControl) => void;
  onActivity?: (activity: AgentExecutionActivity) => void;
}

export interface AgentExecutionActivity {
  phase: 'starting' | 'started' | 'input' | 'sent' | 'waiting' | 'completed';
  detail: string;
}

export interface AgentExecutionSandbox {
  workspaceAccess: 'read' | 'write';
  filesystemAccess: 'none' | 'read' | 'write';
  network: 'allow' | 'deny';
}

export interface AgentExecutionControl {
  pause(): Promise<void>;
  resume(): Promise<void>;
}

export interface AgentExecutionOutput {
  summary: string;
  artifacts: string[];
  testResults: string[];
  usage: BudgetUsage;
}

export interface AgentExecutor {
  readonly agentId: string;
  readonly adapterId: string;
  readonly requiredPermissions?: ReadonlyArray<string>;
  execute(
    request: AgentExecutionRequest,
    signal: AbortSignal,
  ): Promise<AgentExecutionOutput>;
}

export interface ExecutionEvent {
  eventType: string;
  payload: Record<string, unknown>;
  taskId: string | null;
  agentInstanceId: string | null;
  severity: 'info' | 'warning' | 'error';
}

export type ExecutionRuntimeErrorCode =
  | BudgetErrorCode
  | TransitionFailureCode
  | 'task_not_found'
  | 'revision_conflict'
  | 'agent_not_found'
  | 'agent_not_callable'
  | 'permission_scope_required'
  | 'role_binding_required'
  | 'permission_denied'
  | 'workspace_unavailable'
  | 'executor_unavailable'
  | 'adapter_failed'
  | 'execution_timeout';

export class ExecutionRuntimeError extends Error {
  constructor(
    public readonly code: ExecutionRuntimeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ExecutionRuntimeError';
  }
}

export interface ExecutionRuntime {
  register(executor: AgentExecutor): void;
  unregister(agentId: string): void;
  execute(
    input: ExecutionInput,
  ): Promise<ExecutionResult>;
}

export interface ExecutionInput extends Omit<BudgetRequest, 'callId'> {
  projectId: string;
  taskId: string;
  expectedRevision: number;
  instruction: string;
}

interface ExecutionRuntimeOptions {
  agentRegistry: {
    get(agentId: string): AgentRecord | null;
  };
  taskRegistry: TaskRegistryStore;
  budgetRuntime: BudgetRuntime;
  cancellationCoordinator: CancellationCoordinator;
  executionStore: ExecutionStore;
  signer: ExecutionEvidenceSigner;
  authorize: (
    task: TaskRecord,
    agentId: string,
  ) => TaskExecutionAuthorization;
  appendEvent: (event: ExecutionEvent) => void;
  now?: () => Date;
  idFactory?: () => string;
  maxOutputBytes?: number;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function uniqueBounded(values: string[], limit = 256): string[] {
  return [...new Set(values)].slice(-limit);
}

function usageOrUnavailable(
  usage: BudgetUsage | null,
  durationMs: number,
): BudgetUsage {
  return (
    usage ?? {
      trust: 'unavailable',
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      durationMs,
    }
  );
}

export function createExecutionRuntime(
  options: ExecutionRuntimeOptions,
): ExecutionRuntime {
  const now = options.now ?? (() => new Date());
  const idFactory = options.idFactory ?? randomUUID;
  const maxOutputBytes = options.maxOutputBytes ?? 64 * 1024;
  const executors = new Map<string, AgentExecutor>();

  return {
    register(executor) {
      executors.set(executor.agentId, executor);
    },

    unregister(agentId) {
      executors.delete(agentId);
    },

    async execute(input) {
      const task = options.taskRegistry.getTask(
        input.projectId,
        input.taskId,
      );
      if (!task) {
        throw new ExecutionRuntimeError(
          'task_not_found',
          `Task was not found: ${input.taskId}`,
        );
      }
      const project = options.taskRegistry.getProject(input.projectId);
      if (!project?.workspaceRoot) {
        throw new ExecutionRuntimeError(
          'workspace_unavailable',
          `Project ${input.projectId} has no workspace root`,
        );
      }
      return executeTask(task, input, project.workspaceRoot);
    },
  };

  async function executeTask(
    initialTask: TaskRecord,
    input: ExecutionInput,
    workspaceRoot: string,
  ): Promise<ExecutionResult> {
    if (initialTask.revision !== input.expectedRevision) {
      throw new ExecutionRuntimeError(
        'revision_conflict',
        `Task revision conflict for ${initialTask.id}: expected ${input.expectedRevision}, actual ${initialTask.revision}`,
      );
    }
    const agentId = initialTask.assignment.agentId;
    if (!agentId) {
      throw new ExecutionRuntimeError(
        'assignment_required',
        'Execution requires an assigned Agent',
      );
    }
    const agent = options.agentRegistry.get(agentId);
    if (!agent) {
      throw new ExecutionRuntimeError(
        'agent_not_found',
        `Assigned Agent was not found: ${agentId}`,
      );
    }
    if (agent.verificationLevel !== 'callable') {
      throw new ExecutionRuntimeError(
        'agent_not_callable',
        `Agent ${agent.id} is ${agent.verificationLevel}, not callable`,
      );
    }
    const executor = executors.get(agent.id);
    if (!executor) {
      throw new ExecutionRuntimeError(
        'executor_unavailable',
        `No execution adapter is registered for ${agent.id}`,
      );
    }
    const effectivePermissionScope = [
      ...new Set([
        ...initialTask.permissionScope,
        ...(executor.requiredPermissions ?? [
          'process.spawn',
          'workspace.read',
        ]),
      ]),
    ];
    const authorization = options.authorize(
      {
        ...initialTask,
        permissionScope: effectivePermissionScope,
      },
      agent.id,
    );
    if (!authorization.ok) {
      throw new ExecutionRuntimeError(
        authorization.code,
        authorization.message,
      );
    }
    const transition = validateTaskTransition(initialTask, 'running');
    if (!transition.ok) {
      throw new ExecutionRuntimeError(
        transition.code,
        transition.message,
      );
    }

    const executionId = idFactory();
    const callId = `call.${executionId}`.slice(0, 128);
    const startedAt = now().toISOString();
    const request: BudgetRequest = {
      callId,
      estimatedInputTokens: input.estimatedInputTokens,
      estimatedOutputTokens: input.estimatedOutputTokens,
      estimatedCostUsd: input.estimatedCostUsd,
      requestedDurationMs: input.requestedDurationMs,
      isRetry: input.isRetry,
    };

    try {
      options.budgetRuntime.reserve(request);
    } catch (error) {
      if (error instanceof BudgetError) {
        options.appendEvent({
          eventType: 'budget.rejected',
          payload: {
            projectId: initialTask.projectId,
            executionId,
            code: error.code,
            message: error.message,
          },
          taskId: initialTask.id,
          agentInstanceId: agent.id,
          severity: 'warning',
        });
        throw new ExecutionRuntimeError(error.code, error.message);
      }
      throw error;
    }
    options.appendEvent({
      eventType: 'budget.reserved',
      payload: {
        projectId: initialTask.projectId,
        reservationId: callId,
        executionId,
        estimatedTokens:
          input.estimatedInputTokens + input.estimatedOutputTokens,
      },
      taskId: initialTask.id,
      agentInstanceId: agent.id,
      severity: 'info',
    });

    try {
      options.budgetRuntime.authorize(callId);
    } catch (error) {
      options.budgetRuntime.release(callId);
      if (error instanceof BudgetError) {
        options.appendEvent({
          eventType: 'budget.rejected',
          payload: {
            projectId: initialTask.projectId,
            executionId,
            code: error.code,
            message: error.message,
          },
          taskId: initialTask.id,
          agentInstanceId: agent.id,
          severity: 'warning',
        });
        throw new ExecutionRuntimeError(error.code, error.message);
      }
      throw error;
    }
    options.appendEvent({
      eventType: 'budget.authorized',
      payload: {
        projectId: initialTask.projectId,
        reservationId: callId,
        executionId,
      },
      taskId: initialTask.id,
      agentInstanceId: agent.id,
      severity: 'info',
    });

    let runningTask: TaskRecord;
    try {
      runningTask = options.taskRegistry.updateTask(
        {
          ...initialTask,
          status: 'running',
          updatedAt: now().toISOString(),
        },
        input.expectedRevision,
      );
    } catch (error) {
      options.budgetRuntime.release(callId);
      options.appendEvent({
        eventType: 'budget.released',
        payload: {
          projectId: initialTask.projectId,
          reservationId: callId,
          executionId,
        },
        taskId: initialTask.id,
        agentInstanceId: agent.id,
        severity: 'warning',
      });
      if (error instanceof TaskRevisionConflictError) {
        throw new ExecutionRuntimeError('revision_conflict', error.message);
      }
      throw error;
    }

    let runningRecord: ExecutionResult = ExecutionResultSchema.parse({
      id: executionId,
      projectId: initialTask.projectId,
      taskId: initialTask.id,
      agentId: agent.id,
      adapterId: executor.adapterId,
      status: 'running',
      startedAt,
      finishedAt: null,
      taskRevision: runningTask.revision,
      summary: '',
      artifacts: [],
      testResults: [],
      usage: null,
      errorCode: null,
      errorMessage: null,
      evidence: null,
    });
    options.executionStore.save(runningRecord);
    options.appendEvent({
      eventType: 'execution.started',
      payload: {
        projectId: initialTask.projectId,
        executionId,
        adapterId: executor.adapterId,
        instructionDigest: sha256(input.instruction),
      },
      taskId: initialTask.id,
      agentInstanceId: agent.id,
      severity: 'info',
    });

    const abortController = new AbortController();
    let timeoutReached = false;
    let cancellationReason: string | null = null;
    let executionControl: AgentExecutionControl | null = null;
    let paused = false;
    let finishExecution!: () => void;
    const finished = new Promise<void>((resolve) => {
      finishExecution = resolve;
    });
    let terminal = false;
    let timerStartedAt = Date.now();
    let remainingMs = input.requestedDurationMs;
    let timer: NodeJS.Timeout | undefined;
    const armTimer = () => {
      timerStartedAt = Date.now();
      timer = setTimeout(() => {
        timeoutReached = true;
        abortController.abort('execution timeout');
      }, Math.max(1, remainingMs));
      timer.unref();
    };
    const disarmTimer = () => {
      remainingMs = Math.max(
        0,
        remainingMs - (Date.now() - timerStartedAt),
      );
      if (timer) {
        clearTimeout(timer);
      }
    };
    armTimer();

    options.cancellationCoordinator.register(initialTask.id, {
      async cancel(_taskId, reason) {
        if (terminal) {
          return {
            acknowledged: false,
            detail: 'Execution had already finished',
          };
        }
        cancellationReason = reason;
        abortController.abort(reason);
        await finished;
        return {
          acknowledged: true,
          detail: 'Execution adapter stopped after receiving cancellation',
        };
      },
      async pause(_taskId, reason) {
        if (terminal) {
          return {
            acknowledged: false,
            detail: 'Execution had already finished',
          };
        }
        if (!executionControl) {
          return {
            acknowledged: false,
            detail: 'The active executor cannot be suspended',
          };
        }
        if (paused) {
          return {
            acknowledged: true,
            detail: 'Execution is already suspended',
          };
        }
        await executionControl.pause();
        disarmTimer();
        paused = true;
        return {
          acknowledged: true,
          detail: `Execution process suspended: ${reason}`,
        };
      },
      async resume(_taskId, reason) {
        if (terminal) {
          return {
            acknowledged: false,
            detail: 'Execution had already finished',
          };
        }
        if (!executionControl) {
          return {
            acknowledged: false,
            detail: 'The active executor cannot be resumed',
          };
        }
        if (!paused) {
          return {
            acknowledged: false,
            detail: 'Execution is not suspended',
          };
        }
        await executionControl.resume();
        paused = false;
        armTimer();
        return {
          acknowledged: true,
          detail: `Execution process resumed: ${reason}`,
        };
      },
    });

    const invocationStarted = Date.now();
    let output: AgentExecutionOutput | null = null;
    let adapterError: unknown = null;
    try {
      output = await executor.execute(
        {
          executionId,
          projectId: initialTask.projectId,
          taskId: initialTask.id,
          agentId: agent.id,
          adapterId: executor.adapterId,
          instruction: input.instruction,
          workspaceRoot,
          sandbox: {
            workspaceAccess: effectivePermissionScope.includes(
              'workspace.write',
            )
              ? 'write'
              : 'read',
            filesystemAccess: effectivePermissionScope.includes(
              'filesystem.write',
            )
              ? 'write'
              : effectivePermissionScope.includes('filesystem.read')
                ? 'read'
                : 'none',
            network: effectivePermissionScope.includes('network.access')
              ? 'allow'
              : 'deny',
          },
          signal: abortController.signal,
          onControl(control) {
            executionControl = control;
          },
          onActivity(activity) {
            options.appendEvent({
              eventType: 'collaboration.agent_activity',
              payload: {
                projectId: initialTask.projectId,
                taskId: initialTask.id,
                adapterId: executor.adapterId,
                phase: activity.phase,
                content: activity.detail,
              },
              taskId: initialTask.id,
              agentInstanceId: agent.id,
              severity: 'info',
            });
          },
        },
        abortController.signal,
      );
      if (
        Buffer.byteLength(
          canonicalJson({
            summary: output.summary,
            artifacts: output.artifacts,
            testResults: output.testResults,
          }),
          'utf8',
        ) > maxOutputBytes
      ) {
        throw new Error('Adapter output exceeded the configured limit');
      }
    } catch (error) {
      adapterError = error;
    } finally {
      clearTimeout(timer);
      terminal = true;
      executionControl = null;
      options.cancellationCoordinator.unregister(initialTask.id);
    }

    const finishedAt = now().toISOString();
    const durationMs = Math.max(0, Date.now() - invocationStarted);
    const usage = usageOrUnavailable(output?.usage ?? null, durationMs);
    try {
      options.budgetRuntime.settle(callId, usage);
      options.appendEvent({
        eventType: 'budget.settled',
        payload: {
          projectId: initialTask.projectId,
          reservationId: callId,
          executionId,
          trust: usage.trust,
          durationMs: usage.durationMs,
        },
        taskId: initialTask.id,
        agentInstanceId: agent.id,
        severity: 'info',
      });
    } finally {
      finishExecution();
    }

    if (adapterError || output === null) {
      const cancelled = cancellationReason !== null;
      const code = cancelled
        ? null
        : timeoutReached
          ? 'execution_timeout'
          : 'adapter_failed';
      const message =
        cancelled
          ? `Execution cancelled: ${cancellationReason}`
          : adapterError instanceof Error
            ? adapterError.message
            : timeoutReached
              ? 'Execution exceeded its time limit'
              : 'Adapter returned no output';
      let finalTaskRevision = runningTask.revision;
      const currentTask =
        options.taskRegistry.getTask(
          initialTask.projectId,
          initialTask.id,
        ) ?? runningTask;
      if (!cancelled && currentTask.status === 'running') {
        try {
          const failedTask = options.taskRegistry.updateTask(
            {
              ...currentTask,
              status: 'failed',
              updatedAt: finishedAt,
            },
            currentTask.revision,
          );
          finalTaskRevision = failedTask.revision;
        } catch {
          finalTaskRevision = currentTask.revision;
        }
      } else {
        finalTaskRevision = currentTask.revision;
      }
      runningRecord = ExecutionResultSchema.parse({
        ...runningRecord,
        status: cancelled ? 'cancelled' : 'failed',
        finishedAt,
        taskRevision: finalTaskRevision,
        summary: message,
        usage,
        errorCode: code,
        errorMessage: cancelled ? null : message,
      });
      options.executionStore.save(runningRecord);
      options.appendEvent({
        eventType: cancelled
          ? 'execution.cancelled'
          : 'execution.failed',
        payload: {
          projectId: initialTask.projectId,
          executionId,
          errorCode: code,
          message,
          usageTrust: usage.trust,
        },
        taskId: initialTask.id,
        agentInstanceId: agent.id,
        severity: cancelled ? 'warning' : 'error',
      });
      return runningRecord;
    }

    let reviewTask: TaskRecord;
    try {
      const currentTask =
        options.taskRegistry.getTask(
          initialTask.projectId,
          initialTask.id,
        ) ?? runningTask;
      reviewTask = options.taskRegistry.updateTask(
        {
          ...currentTask,
          status: 'review',
          artifacts: uniqueBounded([
            ...currentTask.artifacts,
            ...output.artifacts,
          ]),
          testResults: uniqueBounded([
            ...currentTask.testResults,
            ...output.testResults,
          ]),
          updatedAt: finishedAt,
        },
        currentTask.revision,
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Review transition failed';
      runningRecord = ExecutionResultSchema.parse({
        ...runningRecord,
        status: 'failed',
        finishedAt,
        summary: message,
        usage,
        errorCode: 'adapter_failed',
        errorMessage: message,
      });
      options.executionStore.save(runningRecord);
      options.appendEvent({
        eventType: 'execution.failed',
        payload: {
          projectId: initialTask.projectId,
          executionId,
          errorCode: 'adapter_failed',
          message,
        },
        taskId: initialTask.id,
        agentInstanceId: agent.id,
        severity: 'error',
      });
      return runningRecord;
    }

    const outputDigest = sha256(
      canonicalJson({
        summary: output.summary,
        artifacts: output.artifacts,
        testResults: output.testResults,
      }),
    );
    const evidencePayload = ExecutionEvidencePayloadSchema.parse({
      executionId,
      projectId: initialTask.projectId,
      taskId: initialTask.id,
      agentId: agent.id,
      adapterId: executor.adapterId,
      budgetReservationId: callId,
      taskRevision: reviewTask.revision,
      startedAt,
      finishedAt,
      instructionDigest: sha256(input.instruction),
      outputDigest,
      usage,
      artifacts: output.artifacts,
      testResults: output.testResults,
    });
    const evidence = {
      algorithm: 'hmac-sha256' as const,
      keyId: options.signer.keyId,
      payload: evidencePayload,
      signature: options.signer.sign(evidencePayload),
    };
    runningRecord = ExecutionResultSchema.parse({
      ...runningRecord,
      status: 'completed',
      finishedAt,
      taskRevision: reviewTask.revision,
      summary: output.summary,
      artifacts: output.artifacts,
      testResults: output.testResults,
      usage,
      evidence,
    });
    options.executionStore.save(runningRecord);
    options.appendEvent({
      eventType: 'collaboration.agent_message',
      payload: {
        projectId: initialTask.projectId,
        content: output.summary,
        adapterVerified: true,
        executionId,
        evidenceDigest: outputDigest,
      },
      taskId: initialTask.id,
      agentInstanceId: agent.id,
      severity: 'info',
    });
    options.appendEvent({
      eventType: 'execution.completed',
      payload: {
        projectId: initialTask.projectId,
        executionId,
        adapterId: executor.adapterId,
        outputDigest,
        taskRevision: reviewTask.revision,
        evidenceSignature: evidence.signature,
      },
      taskId: initialTask.id,
      agentInstanceId: agent.id,
      severity: 'info',
    });
    return runningRecord;
  }
}
