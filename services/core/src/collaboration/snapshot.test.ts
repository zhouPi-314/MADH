import type {
  AgentRecord,
  EventEnvelope,
  ProjectRecord,
  TaskRecord,
} from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import { buildCollaborationSnapshot } from './snapshot.js';

const at = '2026-11-28T08:20:00.000Z';

function project(): ProjectRecord {
  return {
    id: 'project.one',
    name: 'Project One',
    description: '',
    status: 'active',
    createdAt: at,
    updatedAt: at,
  };
}

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    projectId: 'project.one',
    parentTaskId: null,
    title: id,
    description: '',
    priority: 'normal',
    weight: 1,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: [],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: [],
    status: 'running',
    completion: 0,
    assignment: {
      agentId: 'agent.one',
      source: 'scheduler',
      reason: null,
      assignedAt: at,
    },
    acceptanceGates: [],
    reviewStatus: 'pending',
    artifacts: [],
    testResults: [],
    revision: 0,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

function agent(): AgentRecord {
  return {
    id: 'agent.one',
    displayName: 'Agent One',
    provider: 'Fixture',
    kind: 'cli',
    adapterId: 'cli',
    source: 'fixture',
    version: '1.0.0',
    installLocation: null,
    endpoint: null,
    authStatus: 'not_required',
    verificationLevel: 'executable',
    health: 'healthy',
    costClass: 'unknown',
    capabilities: [],
    evidence: [
      { kind: 'process', source: 'fixture', summary: 'version', observedAt: at },
    ],
    lastCheckedAt: at,
  };
}

function event(
  eventId: number,
  eventType: string,
  payload: Record<string, unknown>,
  overrides: Partial<EventEnvelope> = {},
): EventEnvelope {
  return {
    eventId,
    eventType,
    schemaVersion: '1.0',
    timestamp: at,
    correlationId: `corr-${eventId}`,
    causationId: null,
    taskId: null,
    agentInstanceId: null,
    roleId: null,
    source: 'fixture',
    severity: 'info',
    payload,
    traceContext: {},
    ...overrides,
  };
}

describe('buildCollaborationSnapshot', () => {
  it('classifies user, system, and Agent messages without fabricating authorship', () => {
    const snapshot = buildCollaborationSnapshot({
      project: project(),
      agents: [agent()],
      tasks: [task('task.one')],
      dependencies: [],
      events: [
        event(
          1,
          'collaboration.user_message',
          { projectId: 'project.one', content: 'Please review.' },
          { source: 'local-user' },
        ),
        event(
          2,
          'collaboration.agent_message',
          { projectId: 'project.one', content: 'Review in progress.' },
            { agentInstanceId: 'agent.one' },
        ),
        event(3, 'task.transitioned', {
          projectId: 'project.one',
          taskId: 'task.one',
          fromStatus: 'ready',
          toStatus: 'running',
        }),
      ],
      generatedAt: at,
    });

    expect(snapshot.messages.map((message) => message.sourceType)).toEqual([
      'user',
      'agent',
      'system',
    ]);
    expect(snapshot.messages[1]).toMatchObject({
      authorAgentId: 'agent.one',
      content: 'Review in progress.',
    });
  });

  it('projects pending work, dependencies, assignments, and handoff edges', () => {
    const snapshot = buildCollaborationSnapshot({
      project: project(),
      agents: [agent()],
      tasks: [
        task('task.one'),
        task('task.two', { status: 'review' }),
        task('task.three', { status: 'blocked' }),
      ],
      dependencies: [
        {
          projectId: 'project.one',
          taskId: 'task.two',
          dependsOnTaskId: 'task.one',
        },
      ],
      events: [
        event(1, 'collaboration.handoff_requested', {
          projectId: 'project.one',
          taskId: 'task.two',
          fromAgentId: 'agent.one',
          toAgentId: 'agent.two',
          reason: 'Specialist review',
        }),
      ],
      generatedAt: at,
    });

    expect(snapshot.pendingTaskIds).toEqual(['task.three', 'task.two']);
    expect(snapshot.graphEdges).toEqual(
      expect.arrayContaining([
        {
          kind: 'dependency',
          fromId: 'task.one',
          toId: 'task.two',
          taskId: 'task.two',
        },
        {
          kind: 'assignment',
          fromId: 'agent.one',
          toId: 'task.one',
          taskId: 'task.one',
        },
        {
          kind: 'handoff',
          fromId: 'agent.one',
          toId: 'agent.two',
          taskId: 'task.two',
        },
      ]),
    );
  });

  it('projects verified desktop UI activity as Agent-authored collaboration messages', () => {
    const snapshot = buildCollaborationSnapshot({
      project: project(),
      agents: [agent()],
      tasks: [task('task.one')],
      dependencies: [],
      events: [
        event(
          1,
          'collaboration.agent_activity',
          {
            projectId: 'project.one',
            content: 'WorkBuddy: response received',
            phase: 'completed',
            adapterId: 'desktop-cdp-workbuddy',
          },
          { agentInstanceId: 'agent.one', taskId: 'task.one' },
        ),
      ],
      generatedAt: at,
    });

    expect(snapshot.messages[0]).toMatchObject({
      sourceType: 'agent',
      authorAgentId: 'agent.one',
      content: 'WorkBuddy: response received',
      messageType: 'collaboration.agent_activity',
    });
  });

  it('ignores events from other projects', () => {
    const snapshot = buildCollaborationSnapshot({
      project: project(),
      agents: [],
      tasks: [],
      dependencies: [],
      events: [
        event(1, 'collaboration.user_message', {
          projectId: 'project.other',
          content: 'Other project',
        }),
      ],
      generatedAt: at,
    });
    expect(snapshot.messages).toEqual([]);
  });
});
