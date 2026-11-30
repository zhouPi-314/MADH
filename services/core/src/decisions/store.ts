import {
  DecisionOverrideSchema,
  DecisionRecordSchema,
  type DecisionOverride,
  type DecisionRecord,
} from '@madh/contracts';

import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';

interface DecisionRow {
  record_json: string;
}

export interface DecisionStore {
  save(record: DecisionRecord): DecisionRecord;
  get(decisionId: string): DecisionRecord | null;
  list(projectId?: string, limit?: number): DecisionRecord[];
  override(decisionId: string, override: DecisionOverride): DecisionRecord;
  close(): void;
}

export function createDecisionStore(
  database: DatabaseHandle,
): DecisionStore {
  migrate(database);
  const parse = (row: DecisionRow): DecisionRecord =>
    DecisionRecordSchema.parse(JSON.parse(row.record_json));

  const get = (decisionId: string): DecisionRecord | null => {
    const row = database
      .prepare('SELECT record_json FROM decisions WHERE id = ?')
      .get(decisionId) as DecisionRow | undefined;
    return row ? parse(row) : null;
  };

  return {
    save(input) {
      const record = DecisionRecordSchema.parse(input);
      database
        .prepare(
          `INSERT INTO decisions (
             id, project_id, task_id, strategy, strategy_used, status,
             created_at, record_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.id,
          record.projectId,
          record.taskId,
          record.strategy,
          record.strategyUsed,
          record.status,
          record.createdAt,
          JSON.stringify(record),
        );
      return record;
    },

    get,

    list(projectId, limit = 100) {
      const rows = projectId
        ? (database
            .prepare(
              `SELECT record_json
               FROM decisions
               WHERE project_id = ?
               ORDER BY created_at DESC, id DESC
               LIMIT ?`,
            )
            .all(projectId, limit) as DecisionRow[])
        : (database
            .prepare(
              `SELECT record_json
               FROM decisions
               ORDER BY created_at DESC, id DESC
               LIMIT ?`,
            )
            .all(limit) as DecisionRow[]);
      return rows.map(parse);
    },

    override(decisionId, input) {
      const override = DecisionOverrideSchema.parse(input);
      return database.transaction(() => {
        const current = get(decisionId);
        if (!current) {
          throw new Error(`Decision was not found: ${decisionId}`);
        }
        if (current.status !== 'active') {
          throw new Error(`Decision is already overridden: ${decisionId}`);
        }
        if (
          override.selectedCandidateId !== null &&
          !current.candidates.some(
            (candidate) => candidate.id === override.selectedCandidateId,
          )
        ) {
          throw new Error(
            `Override candidate was not found: ${override.selectedCandidateId}`,
          );
        }
        const updated = DecisionRecordSchema.parse({
          ...current,
          status: 'overridden',
          override,
        });
        database
          .prepare(
            `UPDATE decisions
             SET status = ?, record_json = ?
             WHERE id = ? AND status = 'active'`,
          )
          .run(updated.status, JSON.stringify(updated), decisionId);
        return updated;
      })();
    },

    close() {
      database.close();
    },
  };
}
