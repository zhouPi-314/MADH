import {
  ExecutionResultSchema,
  type ExecutionResult,
} from '@madh/contracts';

import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';

interface ExecutionRow {
  record_json: string;
}

export interface ExecutionStore {
  save(result: ExecutionResult): ExecutionResult;
  get(executionId: string): ExecutionResult | null;
  listRunning(limit?: number): ExecutionResult[];
  listForTask(
    projectId: string,
    taskId: string,
    limit?: number,
  ): ExecutionResult[];
  close(): void;
}

export function createExecutionStore(
  database: DatabaseHandle,
): ExecutionStore {
  migrate(database);

  const parse = (row: ExecutionRow): ExecutionResult =>
    ExecutionResultSchema.parse(JSON.parse(row.record_json));

  return {
    save(input) {
      const result = ExecutionResultSchema.parse(input);
      const existing = database
        .prepare(
          'SELECT record_json FROM execution_sessions WHERE id = ?',
        )
        .get(result.id) as ExecutionRow | undefined;
      if (existing) {
        const current = parse(existing);
        if (current.status !== 'running') {
          throw new Error(`Execution ${result.id} is terminal`);
        }
        if (
          current.projectId !== result.projectId ||
          current.taskId !== result.taskId ||
          current.agentId !== result.agentId ||
          current.adapterId !== result.adapterId
        ) {
          throw new Error('Execution identity cannot change');
        }
      }

      database
        .prepare(
          `INSERT INTO execution_sessions (
             id, project_id, task_id, agent_id, adapter_id, status,
             started_at, finished_at, task_revision, record_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             status = excluded.status,
             finished_at = excluded.finished_at,
             task_revision = excluded.task_revision,
             record_json = excluded.record_json`,
        )
        .run(
          result.id,
          result.projectId,
          result.taskId,
          result.agentId,
          result.adapterId,
          result.status,
          result.startedAt,
          result.finishedAt,
          result.taskRevision,
          JSON.stringify(result),
        );
      return result;
    },

    get(executionId) {
      const row = database
        .prepare(
          'SELECT record_json FROM execution_sessions WHERE id = ?',
        )
        .get(executionId) as ExecutionRow | undefined;
      return row ? parse(row) : null;
    },

    listRunning(limit = 1_000) {
      return (
        database
          .prepare(
            `SELECT record_json
             FROM execution_sessions
             WHERE status = 'running'
             ORDER BY started_at, id
             LIMIT ?`,
          )
          .all(limit) as ExecutionRow[]
      ).map(parse);
    },

    listForTask(projectId, taskId, limit = 100) {
      return (
        database
          .prepare(
            `SELECT record_json
             FROM execution_sessions
             WHERE project_id = ? AND task_id = ?
             ORDER BY started_at DESC, id DESC
             LIMIT ?`,
          )
          .all(projectId, taskId, limit) as ExecutionRow[]
      ).map(parse);
    },

    close() {
      database.close();
    },
  };
}
