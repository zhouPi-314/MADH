import {
  CollaborationGraphEdgeSchema,
  CollaborationMessageSchema,
  CollaborationSnapshotSchema,
  type AgentRecord,
  type CollaborationMessage,
  type EventEnvelope,
  type ProjectRecord,
  type TaskDependency,
  type TaskRecord,
} from '@madh/contracts';

interface CollaborationSnapshotInput {
  project: ProjectRecord;
  agents: ReadonlyArray<AgentRecord>;
  tasks: ReadonlyArray<TaskRecord>;
  dependencies: ReadonlyArray<TaskDependency>;
  events: ReadonlyArray<EventEnvelope>;
  generatedAt: string;
}

function recordPayload(event: EventEnvelope): Record<string, unknown> {
  return typeof event.payload === 'object' &&
    event.payload !== null &&
    !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {};
}

function text(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function messageContent(event: EventEnvelope): string {
  const payload = recordPayload(event);
  const explicit = text(payload, 'content');
  if (explicit) {
    return explicit;
  }
  if (event.eventType === 'task.created') {
    return `Task created: ${text(payload, 'title') ?? text(payload, 'taskId') ?? 'unnamed task'}`;
  }
  if (event.eventType === 'task.transitioned') {
    return `Task moved from ${text(payload, 'fromStatus') ?? 'unknown'} to ${text(payload, 'toStatus') ?? 'unknown'}`;
  }
  if (event.eventType === 'task.dependencies_replaced') {
    const count = Array.isArray(payload.dependsOnTaskIds)
      ? payload.dependsOnTaskIds.length
      : 0;
    return `Task dependencies replaced with ${count} prerequisite${count === 1 ? '' : 's'}`;
  }
  if (event.eventType === 'collaboration.handoff_requested') {
    return `Handoff requested from ${text(payload, 'fromAgentId') ?? 'unassigned'} to ${text(payload, 'toAgentId') ?? 'unknown'}: ${text(payload, 'reason') ?? 'no reason supplied'}`;
  }
  if (event.eventType.startsWith('collaboration.intervention_')) {
    return `${text(payload, 'action') ?? 'Intervention'} result: ${text(payload, 'detail') ?? text(payload, 'reason') ?? event.eventType}`;
  }
  return event.eventType;
}

function sourceType(event: EventEnvelope): 'user' | 'agent' | 'system' {
  if (event.eventType === 'collaboration.user_message') {
    return 'user';
  }
  if (
    event.eventType === 'collaboration.agent_message' ||
    event.eventType === 'collaboration.agent_activity'
  ) {
    return 'agent';
  }
  return 'system';
}

function projectEvent(
  event: EventEnvelope,
  projectId: string,
): boolean {
  const payload = recordPayload(event);
  if (payload.projectId !== projectId) {
    return false;
  }
  return (
    event.eventType.startsWith('collaboration.') ||
    event.eventType.startsWith('task.') ||
    event.eventType === 'project.created'
  );
}

export function buildCollaborationSnapshot(input: CollaborationSnapshotInput) {
  const messages: CollaborationMessage[] = [];
  const handoffEdges: ReturnType<typeof CollaborationGraphEdgeSchema.parse>[] =
    [];

  for (const event of input.events) {
    if (!projectEvent(event, input.project.id)) {
      continue;
    }
    const type = sourceType(event);
    if (type === 'agent' && event.agentInstanceId === null) {
      continue;
    }
    const payload = recordPayload(event);
    messages.push(
      CollaborationMessageSchema.parse({
        eventId: event.eventId,
        projectId: input.project.id,
        taskId: event.taskId ?? text(payload, 'taskId'),
        roleId: event.roleId,
        authorAgentId: type === 'agent' ? event.agentInstanceId : null,
        sourceType: type,
        messageType: event.eventType,
        content: messageContent(event),
        severity: event.severity,
        timestamp: event.timestamp,
        rawPayload: event.payload,
      }),
    );

    if (
      event.eventType === 'collaboration.handoff_requested' &&
      text(payload, 'fromAgentId') &&
      text(payload, 'toAgentId') &&
      (event.taskId ?? text(payload, 'taskId'))
    ) {
      handoffEdges.push(
        CollaborationGraphEdgeSchema.parse({
          kind: 'handoff',
          fromId: text(payload, 'fromAgentId'),
          toId: text(payload, 'toAgentId'),
          taskId: event.taskId ?? text(payload, 'taskId'),
        }),
      );
    }
  }

  const graphEdges = [
    ...input.dependencies.map((dependency) =>
      CollaborationGraphEdgeSchema.parse({
        kind: 'dependency',
        fromId: dependency.dependsOnTaskId,
        toId: dependency.taskId,
        taskId: dependency.taskId,
      }),
    ),
    ...input.tasks
      .filter((task) => task.assignment.agentId !== null)
      .map((task) =>
        CollaborationGraphEdgeSchema.parse({
          kind: 'assignment',
          fromId: task.assignment.agentId,
          toId: task.id,
          taskId: task.id,
        }),
      ),
    ...handoffEdges,
  ];

  return CollaborationSnapshotSchema.parse({
    project: input.project,
    agents: input.agents,
    tasks: input.tasks,
    messages: messages.sort((left, right) => left.eventId - right.eventId),
    pendingTaskIds: input.tasks
      .filter((task) => task.status === 'blocked' || task.status === 'review')
      .map((task) => task.id)
      .sort((left, right) => left.localeCompare(right)),
    graphEdges,
    generatedAt: input.generatedAt,
  });
}
