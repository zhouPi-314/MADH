import type {
  AgentRecord,
  EnvironmentSnapshot,
  TaskRecord,
} from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import {
  recommendTaskAgents,
  scheduleReadyTasks,
} from './scheduler.js';

const observedAt = '2026-11-28T06:40:00.000Z';

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task.api',
    projectId: 'project.fixture',
    parentTaskId: null,
    title: 'Build task API',
    description: '',
    priority: 'high',
    weight: 8,
    estimatedMinutes: null,
    dueAt: null,
    requiredCapabilities: ['code.edit', 'test.run'],
    candidateAgentIds: [],
    budgetPolicyId: null,
    permissionScope: [],
    status: 'ready',
    completion: 0,
    assignment: {
      agentId: null,
      source: 'none',
      reason: null,
      assignedAt: null,
    },
    acceptanceGates: [],
    reviewStatus: 'pending',
    artifacts: [],
    testResults: [],
    revision: 0,
    createdAt: observedAt,
    updatedAt: observedAt,
    ...overrides,
  };
}

function agent(
  id: string,
  capabilities: string[],
  overrides: Partial<AgentRecord> = {},
): AgentRecord {
  return {
    id,
    displayName: id,
    provider: 'Fixture',
    kind: 'cli',
    adapterId: 'cli-process',
    source: 'fixture',
    version: '1.0.0',
    installLocation: null,
    endpoint: null,
    authStatus: 'authenticated',
    verificationLevel: 'callable',
    health: 'healthy',
    costClass: 'unknown',
    capabilities: capabilities.map((capabilityId) => ({
      id: capabilityId,
      name: capabilityId,
      supported: true,
      evidence: 'fixture',
    })),
    evidence: [
      {
        kind: 'protocol',
        source: id,
        summary: 'Fixture protocol evidence',
        observedAt,
      },
    ],
    lastCheckedAt: observedAt,
    ...overrides,
  };
}

function environment(
  supportedCapabilities: string[] = [],
): EnvironmentSnapshot {
  return {
    schemaVersion: '1.0',
    lastDetectedAt: observedAt,
    tools: [],
    capabilities: supportedCapabilities.map((id) => ({
      id,
      name: id,
      supported: true,
      evidence: [`environment.${id}`],
    })),
  };
}

describe('recommendTaskAgents', () => {
  it('excludes an Agent missing a capability that the environment cannot cover', () => {
    const recommendations = recommendTaskAgents(
      task(),
      [agent('agent.codex', ['code.edit'])],
      environment(),
    );

    expect(recommendations).toEqual([]);
  });

  it('uses supported environment evidence to cover a tool capability', () => {
    const recommendations = recommendTaskAgents(
      task(),
      [agent('agent.codex', ['code.edit'])],
      environment(['test.run']),
    );

    expect(recommendations).toEqual([
      {
        agentId: 'agent.codex',
        score: 103,
        reasons: [
          'high priority +20',
          'weight +8',
          'callable verification +40',
          'healthy +20',
          'environment provides test.run +15',
        ],
      },
    ]);
  });

  it('ranks verified healthy Agents ahead only among true matches', () => {
    const recommendations = recommendTaskAgents(
      task(),
      [
        agent('agent.basic', ['code.edit', 'test.run'], {
          authStatus: 'unknown',
          verificationLevel: 'executable',
          health: 'degraded',
          evidence: [
            {
              kind: 'process',
              source: 'agent.basic',
              summary: 'version probe',
              observedAt,
            },
          ],
        }),
        agent('agent.codex', ['code.edit', 'test.run']),
      ],
      environment(),
    );

    expect(recommendations.map((item) => item.agentId)).toEqual([
      'agent.codex',
      'agent.basic',
    ]);
    expect(recommendations[0]).toMatchObject({
      score: 88,
      reasons: [
        'high priority +20',
        'weight +8',
        'callable verification +40',
        'healthy +20',
      ],
    });
    expect(recommendations[1]).toMatchObject({
      score: 53,
      reasons: [
        'high priority +20',
        'weight +8',
        'executable verification +20',
        'degraded health +5',
      ],
    });
  });

  it('adds a due-date bonus and respects candidate Agent restrictions', () => {
    const soon = new Date(Date.now() + 6 * 60 * 60 * 1_000).toISOString();
    const recommendations = recommendTaskAgents(
      task({ dueAt: soon, candidateAgentIds: ['agent.codex'] }),
      [
        agent('agent.codex', ['code.edit', 'test.run']),
        agent('agent.other', ['code.edit', 'test.run']),
      ],
      environment(),
    );

    expect(recommendations).toHaveLength(1);
    expect(recommendations[0]?.agentId).toBe('agent.codex');
    expect(recommendations[0]?.score).toBe(98);
    expect(recommendations[0]?.reasons).toContain('due within 24h +10');
  });

  it('excludes offline Agents', () => {
    expect(
      recommendTaskAgents(
        task(),
        [
          agent('agent.offline', ['code.edit', 'test.run'], {
            health: 'offline',
          }),
        ],
        environment(),
      ),
    ).toEqual([]);
  });
});

describe('scheduleReadyTasks', () => {
  it('returns explainable recommendations for dependency-ready tasks only', () => {
    const prerequisite = task({
      id: 'task.prereq',
      status: 'completed',
      completion: 1,
      requiredCapabilities: [],
    });
    const build = task({
      id: 'task.api',
      dueAt: new Date(Date.now() + 6 * 60 * 60 * 1_000).toISOString(),
    });
    const blocked = task({
      id: 'task.ui',
      priority: 'critical',
      status: 'ready',
    });

    const scheduled = scheduleReadyTasks(
      [prerequisite, build, blocked],
      [
        {
          projectId: 'project.fixture',
          taskId: 'task.api',
          dependsOnTaskId: 'task.prereq',
        },
        {
          projectId: 'project.fixture',
          taskId: 'task.ui',
          dependsOnTaskId: 'task.api',
        },
      ],
      [agent('agent.codex', ['code.edit', 'test.run'])],
      environment(),
    );

    expect(scheduled.map((item) => item.taskId)).toEqual(['task.api']);
    expect(scheduled[0]).toMatchObject({
      priority: 'high',
      missingCapabilities: [],
      recommendations: [{ agentId: 'agent.codex' }],
    });
  });
});
