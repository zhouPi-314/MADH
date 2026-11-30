import {
  ProjectRecordSchema,
  TaskDependencySchema,
  TaskRecordSchema,
  type ProjectRecord,
  type TaskDependency,
  type TaskRecord,
} from '@madh/contracts';

import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';
import { DependencyGraphError, findDependencyCycle } from './graph.js';

interface ProjectRow {
  record_json: string;
}

interface TaskRow {
  record_json: string;
}

interface DependencyRow {
  project_id: string;
  task_id: string;
  depends_on_task_id: string;
}

export interface TaskRegistryStore {
  upsertProject(project: ProjectRecord): ProjectRecord;
  getProject(projectId: string): ProjectRecord | null;
  listProjects(): ProjectRecord[];
  upsertTask(task: TaskRecord): TaskRecord;
  updateTask(task: TaskRecord, expectedRevision: number): TaskRecord;
  getTask(projectId: string, taskId: string): TaskRecord | null;
  listTasks(projectId: string): TaskRecord[];
  replaceDependencies(
    projectId: string,
    dependencies: TaskDependency[],
  ): TaskDependency[];
  replaceTaskDependencies(
    projectId: string,
    taskId: string,
    dependencies: TaskDependency[],
    expectedRevision: number,
  ): { task: TaskRecord; dependencies: TaskDependency[] };
  listDependencies(projectId: string): TaskDependency[];
  close(): void;
}

export class TaskRevisionConflictError extends Error {
  constructor(
    public readonly taskId: string,
    public readonly expectedRevision: number,
    public readonly actualRevision: number | null,
  ) {
    super(
      `Task revision conflict for ${taskId}: expected ${expectedRevision}, actual ${actualRevision ?? 'missing'}`,
    );
    this.name = 'TaskRevisionConflictError';
  }
}

function parsedProject(row: ProjectRow): ProjectRecord {
  return ProjectRecordSchema.parse(JSON.parse(row.record_json));
}

function parsedTask(row: TaskRow): TaskRecord {
  return TaskRecordSchema.parse(JSON.parse(row.record_json));
}

function parsedDependency(row: DependencyRow): TaskDependency {
  return TaskDependencySchema.parse({
    projectId: row.project_id,
    taskId: row.task_id,
    dependsOnTaskId: row.depends_on_task_id,
  });
}

export function createTaskRegistryStore(
  database: DatabaseHandle,
): TaskRegistryStore {
  migrate(database);

  const getProject = (projectId: string): ProjectRecord | null => {
    const row = database
      .prepare('SELECT record_json FROM projects WHERE id = ?')
      .get(projectId) as ProjectRow | undefined;
    return row ? parsedProject(row) : null;
  };

  const listProjects = (): ProjectRecord[] =>
    (
      database
        .prepare(
          'SELECT record_json FROM projects ORDER BY status, name, id',
        )
        .all() as ProjectRow[]
    ).map(parsedProject);

  const getTask = (
    projectId: string,
    taskId: string,
  ): TaskRecord | null => {
    const row = database
      .prepare(
        'SELECT record_json FROM tasks WHERE project_id = ? AND id = ?',
      )
      .get(projectId, taskId) as TaskRow | undefined;
    return row ? parsedTask(row) : null;
  };

  const listTasks = (projectId: string): TaskRecord[] =>
    (
      database
        .prepare(
          'SELECT record_json FROM tasks WHERE project_id = ? ORDER BY id',
        )
        .all(projectId) as TaskRow[]
    ).map(parsedTask);

  const listDependencies = (projectId: string): TaskDependency[] =>
    (
      database
        .prepare(
          `SELECT project_id, task_id, depends_on_task_id
           FROM task_dependencies
           WHERE project_id = ?
           ORDER BY task_id, depends_on_task_id`,
        )
        .all(projectId) as DependencyRow[]
    ).map(parsedDependency);

  return {
    upsertProject(project) {
      const parsed = ProjectRecordSchema.parse(project);
      database
        .prepare(
          `INSERT INTO projects (
             id, name, workspace_root, status, created_at, updated_at, record_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             workspace_root = excluded.workspace_root,
             status = excluded.status,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at,
             record_json = excluded.record_json`,
        )
        .run(
          parsed.id,
          parsed.name,
          parsed.workspaceRoot,
          parsed.status,
          parsed.createdAt,
          parsed.updatedAt,
          JSON.stringify(parsed),
        );
      return parsed;
    },

    getProject,
    listProjects,

    upsertTask(task) {
      const parsed = TaskRecordSchema.parse(task);
      database
        .prepare(
          `INSERT INTO tasks (
             id, project_id, parent_task_id, title, status, priority,
             weight, completion, revision, updated_at, record_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             project_id = excluded.project_id,
             parent_task_id = excluded.parent_task_id,
             title = excluded.title,
             status = excluded.status,
             priority = excluded.priority,
             weight = excluded.weight,
             completion = excluded.completion,
             revision = excluded.revision,
             updated_at = excluded.updated_at,
             record_json = excluded.record_json`,
        )
        .run(
          parsed.id,
          parsed.projectId,
          parsed.parentTaskId,
          parsed.title,
          parsed.status,
          parsed.priority,
          parsed.weight,
          parsed.completion,
          parsed.revision,
          parsed.updatedAt,
          JSON.stringify(parsed),
        );
      return parsed;
    },

    updateTask(task, expectedRevision) {
      const parsed = TaskRecordSchema.parse(task);
      return database.transaction(() => {
        const current = getTask(parsed.projectId, parsed.id);
        if (!current || current.revision !== expectedRevision) {
          throw new TaskRevisionConflictError(
            parsed.id,
            expectedRevision,
            current?.revision ?? null,
          );
        }
        const updated = TaskRecordSchema.parse({
          ...parsed,
          revision: expectedRevision + 1,
        });
        const result = database
          .prepare(
            `UPDATE tasks SET
               parent_task_id = ?,
               title = ?,
               status = ?,
               priority = ?,
               weight = ?,
               completion = ?,
               revision = ?,
               updated_at = ?,
               record_json = ?
             WHERE project_id = ? AND id = ? AND revision = ?`,
          )
          .run(
            updated.parentTaskId,
            updated.title,
            updated.status,
            updated.priority,
            updated.weight,
            updated.completion,
            updated.revision,
            updated.updatedAt,
            JSON.stringify(updated),
            updated.projectId,
            updated.id,
            expectedRevision,
          );
        if (result.changes !== 1) {
          throw new TaskRevisionConflictError(
            updated.id,
            expectedRevision,
            current.revision,
          );
        }
        return updated;
      })();
    },

    getTask,
    listTasks,

    replaceDependencies(projectId, dependencies) {
      const parsed = dependencies.map((dependency) =>
        TaskDependencySchema.parse(dependency),
      );
      if (parsed.some((dependency) => dependency.projectId !== projectId)) {
        throw new DependencyGraphError(
          `Cross-project dependency replacement is not allowed for ${projectId}`,
          'cross_project_dependency',
        );
      }

      const tasks = listTasks(projectId);
      const cycle = findDependencyCycle(tasks, parsed);
      if (cycle) {
        throw new DependencyGraphError(
          `Dependency cycle: ${cycle.join(' -> ')}`,
          'cycle',
        );
      }

      database.transaction(() => {
        database
          .prepare('DELETE FROM task_dependencies WHERE project_id = ?')
          .run(projectId);
        const insert = database.prepare(
          `INSERT INTO task_dependencies (
             project_id, task_id, depends_on_task_id
           ) VALUES (?, ?, ?)`,
        );
        for (const dependency of parsed) {
          insert.run(
            dependency.projectId,
            dependency.taskId,
            dependency.dependsOnTaskId,
          );
        }
      })();
      return listDependencies(projectId);
    },

    replaceTaskDependencies(
      projectId,
      taskId,
      dependencies,
      expectedRevision,
    ) {
      const parsed = dependencies.map((dependency) =>
        TaskDependencySchema.parse(dependency),
      );
      if (
        parsed.some(
          (dependency) =>
            dependency.projectId !== projectId ||
            dependency.taskId !== taskId,
        )
      ) {
        throw new DependencyGraphError(
          `Cross-project or cross-task dependency replacement is not allowed for ${projectId}/${taskId}`,
          'cross_project_dependency',
        );
      }

      return database.transaction(() => {
        const current = getTask(projectId, taskId);
        if (!current || current.revision !== expectedRevision) {
          throw new TaskRevisionConflictError(
            taskId,
            expectedRevision,
            current?.revision ?? null,
          );
        }
        const tasks = listTasks(projectId);
        const proposed = [
          ...listDependencies(projectId).filter(
            (dependency) => dependency.taskId !== taskId,
          ),
          ...parsed,
        ];
        const cycle = findDependencyCycle(tasks, proposed);
        if (cycle) {
          throw new DependencyGraphError(
            `Dependency cycle: ${cycle.join(' -> ')}`,
            'cycle',
          );
        }

        database
          .prepare(
            'DELETE FROM task_dependencies WHERE project_id = ? AND task_id = ?',
          )
          .run(projectId, taskId);
        const insert = database.prepare(
          `INSERT INTO task_dependencies (
             project_id, task_id, depends_on_task_id
           ) VALUES (?, ?, ?)`,
        );
        for (const dependency of parsed) {
          insert.run(
            dependency.projectId,
            dependency.taskId,
            dependency.dependsOnTaskId,
          );
        }
        const updated = TaskRecordSchema.parse({
          ...current,
          revision: expectedRevision + 1,
          updatedAt: new Date().toISOString(),
        });
        database
          .prepare(
            `UPDATE tasks SET revision = ?, updated_at = ?, record_json = ?
             WHERE project_id = ? AND id = ? AND revision = ?`,
          )
          .run(
            updated.revision,
            updated.updatedAt,
            JSON.stringify(updated),
            projectId,
            taskId,
            expectedRevision,
          );
        return {
          task: updated,
          dependencies: listDependencies(projectId).filter(
            (dependency) => dependency.taskId === taskId,
          ),
        };
      })();
    },

    listDependencies,

    close() {
      database.close();
    },
  };
}
