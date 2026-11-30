import type {
  AgentRecord,
  EnvironmentSnapshot,
  ScheduledTask,
  TaskDependency,
  TaskPriority,
  TaskRecommendation,
  TaskRecord,
} from '@madh/contracts';

import { readyTaskIds } from './graph.js';

const priorityPoints: Record<TaskPriority, number> = {
  low: 5,
  normal: 10,
  high: 20,
  critical: 30,
};

const priorityOrder: Record<TaskPriority, number> = {
  low: 1,
  normal: 2,
  high: 3,
  critical: 4,
};

const verificationPoints: Record<
  AgentRecord['verificationLevel'],
  number
> = {
  discovered: 10,
  executable: 20,
  authenticated: 30,
  callable: 40,
};

const healthPoints: Record<AgentRecord['health'], number> = {
  unknown: 0,
  degraded: 5,
  healthy: 20,
  offline: 0,
};

function supportedCapabilities(
  agent: AgentRecord,
): Set<string> {
  return new Set(
    agent.capabilities
      .filter((capability) => capability.supported)
      .map((capability) => capability.id),
  );
}

function environmentCapabilities(
  environment: EnvironmentSnapshot,
): Set<string> {
  return new Set(
    environment.capabilities
      .filter((capability) => capability.supported)
      .map((capability) => capability.id),
  );
}

function dueBonus(dueAt: string | null, now: number): number {
  if (!dueAt) {
    return 0;
  }
  const remaining = new Date(dueAt).getTime() - now;
  if (remaining <= 24 * 60 * 60 * 1_000) {
    return 10;
  }
  if (remaining <= 7 * 24 * 60 * 60 * 1_000) {
    return 5;
  }
  return 0;
}

function eligibleAgents(
  task: TaskRecord,
  agents: ReadonlyArray<AgentRecord>,
): AgentRecord[] {
  const allowed =
    task.candidateAgentIds.length === 0
      ? null
      : new Set(task.candidateAgentIds);
  return agents
    .filter(
      (agent) =>
        agent.health !== 'offline' && (!allowed || allowed.has(agent.id)),
    )
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function recommendTaskAgents(
  task: TaskRecord,
  agents: ReadonlyArray<AgentRecord>,
  environment: EnvironmentSnapshot,
): TaskRecommendation[] {
  const now = Date.now();
  const environmentCaps = environmentCapabilities(environment);
  const recommendations: (TaskRecommendation & {
    verificationLevel: AgentRecord['verificationLevel'];
  })[] = [];

  for (const agent of eligibleAgents(task, agents)) {
    const agentCaps = supportedCapabilities(agent);
    if (
      task.requiredCapabilities.some(
        (capability) =>
          !agentCaps.has(capability) && !environmentCaps.has(capability),
      )
    ) {
      continue;
    }

    const reasons = [
      `${task.priority} priority +${priorityPoints[task.priority]}`,
      `weight +${task.weight}`,
      `${agent.verificationLevel} verification +${verificationPoints[agent.verificationLevel]}`,
      `${
        agent.health === 'healthy'
          ? agent.health
          : `${agent.health} health`
      } +${healthPoints[agent.health]}`,
    ];
    let score =
      priorityPoints[task.priority] +
      task.weight +
      verificationPoints[agent.verificationLevel] +
      healthPoints[agent.health];

    for (const capability of task.requiredCapabilities) {
      if (!agentCaps.has(capability) && environmentCaps.has(capability)) {
        score += 15;
        reasons.push(`environment provides ${capability} +15`);
      }
    }

    const deadlineBonus = dueBonus(task.dueAt, now);
    if (deadlineBonus === 10) {
      score += deadlineBonus;
      reasons.push('due within 24h +10');
    } else if (deadlineBonus === 5) {
      score += deadlineBonus;
      reasons.push('due within 7d +5');
    }

    recommendations.push({
      agentId: agent.id,
      score,
      reasons,
      verificationLevel: agent.verificationLevel,
    });
  }

  return recommendations
    .sort(
      (left, right) =>
        right.score - left.score ||
        verificationPoints[right.verificationLevel] -
          verificationPoints[left.verificationLevel] ||
        left.agentId.localeCompare(right.agentId),
    )
    .map(({ verificationLevel: _verificationLevel, ...recommendation }) =>
      recommendation,
    );
}

export function scheduleReadyTasks(
  tasks: ReadonlyArray<TaskRecord>,
  dependencies: ReadonlyArray<TaskDependency>,
  agents: ReadonlyArray<AgentRecord>,
  environment: EnvironmentSnapshot,
): ScheduledTask[] {
  const completed = new Set(
    tasks
      .filter((task) => task.status === 'completed')
      .map((task) => task.id),
  );
  const ready = new Set(
    readyTaskIds(tasks, dependencies, completed),
  );
  const environmentCaps = environmentCapabilities(environment);

  return tasks
    .filter((task) => ready.has(task.id))
    .map((task) => {
      const eligible = eligibleAgents(task, agents);
      const agentCaps = new Set(
        eligible.flatMap((agent) => [...supportedCapabilities(agent)]),
      );
      return {
        task,
        scheduled: {
          taskId: task.id,
          priority: task.priority,
          weight: task.weight,
          dueAt: task.dueAt,
          recommendations: recommendTaskAgents(task, agents, environment),
          missingCapabilities: task.requiredCapabilities.filter(
            (capability) =>
              !agentCaps.has(capability) &&
              !environmentCaps.has(capability),
          ),
        } satisfies ScheduledTask,
      };
    })
    .sort(
      (left, right) =>
        priorityOrder[right.task.priority] -
          priorityOrder[left.task.priority] ||
        (left.task.dueAt ?? '9999').localeCompare(
          right.task.dueAt ?? '9999',
        ) ||
        right.task.weight - left.task.weight ||
        left.task.id.localeCompare(right.task.id),
    )
    .map(({ scheduled }) => scheduled);
}
