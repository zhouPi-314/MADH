import {
  ExecutionResultSchema,
} from '@madh/contracts';

import type { ExecutionStore } from './store.js';
import type { TaskRegistryStore } from '../tasks/registry.js';

export interface RecoveryEvent {
  eventType: 'execution.interrupted';
  payload: {
    projectId: string;
    executionId: string;
    taskId: string;
    agentId: string;
  };
  taskId: string;
  agentInstanceId: string;
  severity: 'warning';
}

export function recoverInterruptedExecutions(options: {
  taskRegistry: Pick<TaskRegistryStore, 'getTask' | 'updateTask'>;
  executionStore: Pick<ExecutionStore, 'listRunning' | 'save'>;
  appendEvent: (event: RecoveryEvent) => void;
  now?: () => Date;
}): number {
  const now = options.now ?? (() => new Date());
  const running = options.executionStore.listRunning();

  for (const execution of running) {
    const finishedAt = now().toISOString();
    let task = options.taskRegistry.getTask(
      execution.projectId,
      execution.taskId,
    );
    let taskRevision = execution.taskRevision;
    if (task?.status === 'running') {
      task = options.taskRegistry.updateTask(
        {
          ...task,
          status: 'failed',
          updatedAt: finishedAt,
        },
        task.revision,
      );
      taskRevision = task.revision;
    }

    options.executionStore.save(
      ExecutionResultSchema.parse({
        ...execution,
        status: 'failed',
        finishedAt,
        taskRevision,
        summary: 'Execution was interrupted by a service restart.',
        errorCode: 'service_interrupted',
        errorMessage:
          'MADH restarted while the execution process was not under control.',
      }),
    );
    options.appendEvent({
      eventType: 'execution.interrupted',
      payload: {
        projectId: execution.projectId,
        executionId: execution.id,
        taskId: execution.taskId,
        agentId: execution.agentId,
      },
      taskId: execution.taskId,
      agentInstanceId: execution.agentId,
      severity: 'warning',
    });
  }

  return running.length;
}
