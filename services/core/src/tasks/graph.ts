import type {
  TaskDependency,
  TaskRecord,
  WeightedProgress,
} from '@madh/contracts';

export class DependencyGraphError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'duplicate_dependency'
      | 'missing_dependency_task'
      | 'cross_project_dependency'
      | 'cycle',
  ) {
    super(message);
    this.name = 'DependencyGraphError';
  }
}

function taskMap(tasks: ReadonlyArray<TaskRecord>): Map<string, TaskRecord> {
  return new Map(tasks.map((task) => [task.id, task]));
}

function adjacency(
  tasks: ReadonlyArray<TaskRecord>,
  dependencies: ReadonlyArray<TaskDependency>,
): Map<string, string[]> {
  const byId = taskMap(tasks);
  const edges = new Map<string, string[]>(
    tasks.map((task) => [task.id, []]),
  );
  const seen = new Set<string>();

  for (const dependency of dependencies) {
    if (dependency.taskId === dependency.dependsOnTaskId) {
      throw new DependencyGraphError(
        `Self dependency is not allowed for ${dependency.taskId}`,
        'duplicate_dependency',
      );
    }
    const dependent = byId.get(dependency.taskId);
    const prerequisite = byId.get(dependency.dependsOnTaskId);
    if (!dependent || !prerequisite) {
      throw new DependencyGraphError(
        `Missing dependency task for edge ${dependency.taskId} -> ${dependency.dependsOnTaskId}`,
        'missing_dependency_task',
      );
    }
    if (
      dependent.projectId !== prerequisite.projectId ||
      dependent.projectId !== dependency.projectId
    ) {
      throw new DependencyGraphError(
        `Cross-project dependency is not allowed for ${dependency.taskId}`,
        'cross_project_dependency',
      );
    }

    const key = `${dependency.taskId}\u0000${dependency.dependsOnTaskId}`;
    if (seen.has(key)) {
      throw new DependencyGraphError(
        `Duplicate dependency ${dependency.taskId} -> ${dependency.dependsOnTaskId}`,
        'duplicate_dependency',
      );
    }
    seen.add(key);
    edges.get(dependency.taskId)?.push(dependency.dependsOnTaskId);
  }

  for (const values of edges.values()) {
    values.sort((left, right) => left.localeCompare(right));
  }
  return edges;
}

export function findDependencyCycle(
  tasks: ReadonlyArray<TaskRecord>,
  dependencies: ReadonlyArray<TaskDependency>,
): string[] | null {
  const edges = adjacency(tasks, dependencies);
  const state = new Map<string, 'visiting' | 'visited'>();
  const stack: string[] = [];

  function visit(taskId: string): string[] | null {
    const current = state.get(taskId);
    if (current === 'visiting') {
      const cycleStart = stack.indexOf(taskId);
      return [...stack.slice(cycleStart), taskId];
    }
    if (current === 'visited') {
      return null;
    }

    state.set(taskId, 'visiting');
    stack.push(taskId);
    for (const prerequisite of edges.get(taskId) ?? []) {
      const cycle = visit(prerequisite);
      if (cycle) {
        return cycle;
      }
    }
    stack.pop();
    state.set(taskId, 'visited');
    return null;
  }

  for (const taskId of [...edges.keys()].sort((left, right) =>
    left.localeCompare(right),
  )) {
    const cycle = visit(taskId);
    if (cycle) {
      return cycle;
    }
  }
  return null;
}

export function topologicalOrder(
  tasks: ReadonlyArray<TaskRecord>,
  dependencies: ReadonlyArray<TaskDependency>,
): string[] {
  const edges = adjacency(tasks, dependencies);
  const indegree = new Map<string, number>(
    tasks.map((task) => [task.id, edges.get(task.id)?.length ?? 0]),
  );
  const dependents = new Map<string, string[]>(
    tasks.map((task) => [task.id, []]),
  );
  for (const dependency of dependencies) {
    dependents.get(dependency.dependsOnTaskId)?.push(dependency.taskId);
  }
  for (const values of dependents.values()) {
    values.sort((left, right) => left.localeCompare(right));
  }

  const available = tasks
    .filter((task) => indegree.get(task.id) === 0)
    .map((task) => task.id)
    .sort((left, right) => left.localeCompare(right));
  const order: string[] = [];

  while (available.length > 0) {
    const taskId = available.shift();
    if (!taskId) {
      break;
    }
    order.push(taskId);
    for (const dependent of dependents.get(taskId) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, next);
      if (next === 0) {
        available.push(dependent);
        available.sort((left, right) => left.localeCompare(right));
      }
    }
  }

  if (order.length !== tasks.length) {
    const cycle = findDependencyCycle(tasks, dependencies);
    throw new DependencyGraphError(
      `Dependency cycle: ${cycle?.join(' -> ') ?? 'unknown'}`,
      'cycle',
    );
  }
  return order;
}

export function readyTaskIds(
  tasks: ReadonlyArray<TaskRecord>,
  dependencies: ReadonlyArray<TaskDependency>,
  completedTaskIds: ReadonlySet<string>,
): string[] {
  adjacency(tasks, dependencies);
  const prerequisites = new Map<string, string[]>();
  for (const dependency of dependencies) {
    const current = prerequisites.get(dependency.taskId) ?? [];
    current.push(dependency.dependsOnTaskId);
    prerequisites.set(
      dependency.taskId,
      current.sort((left, right) => left.localeCompare(right)),
    );
  }

  return tasks
    .filter(
      (task) =>
        task.status === 'ready' &&
        (prerequisites.get(task.id) ?? []).every((taskId) =>
          completedTaskIds.has(taskId),
        ),
    )
    .map((task) => task.id)
    .sort((left, right) => left.localeCompare(right));
}

export function parentHierarchyCycle(
  tasks: ReadonlyArray<TaskRecord>,
  taskId: string,
  parentTaskId: string,
): string[] | null {
  const byId = taskMap(tasks);
  const seen = new Set([taskId]);
  const path = [taskId];
  let current: string | null = parentTaskId;

  while (current) {
    if (seen.has(current)) {
      return [...path, current];
    }
    seen.add(current);
    path.push(current);
    current = byId.get(current)?.parentTaskId ?? null;
  }
  return null;
}

export function calculateWeightedProgress(
  tasks: ReadonlyArray<TaskRecord>,
): WeightedProgress {
  const remaining = tasks.filter(
    (task) => task.status !== 'cancelled' && task.status !== 'skipped',
  );
  const totalWeight = remaining.reduce((sum, task) => sum + task.weight, 0);
  const completedWeight = remaining.reduce(
    (sum, task) => sum + task.weight * task.completion,
    0,
  );

  return {
    completion: totalWeight === 0 ? 0 : completedWeight / totalWeight,
    known: totalWeight > 0,
    totalWeight,
    completedWeight,
  };
}
