import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';
import type { ResourceSnapshot } from './provider.js';

export interface ResourceHistoryStore {
  record(snapshot: ResourceSnapshot): void;
  count(): number;
  listRecent(limit: number): ResourceSnapshot[];
}

export function createResourceHistoryStore(
  database: DatabaseHandle,
  retention = 1_000,
): ResourceHistoryStore {
  migrate(database);
  return {
    record(snapshot) {
      database
        .prepare(
          'INSERT INTO resource_snapshots (captured_at, snapshot_json) VALUES (?, ?)',
        )
        .run(snapshot.capturedAt, JSON.stringify(snapshot));
      database
        .prepare(
          `DELETE FROM resource_snapshots
           WHERE id NOT IN (
             SELECT id FROM resource_snapshots ORDER BY id DESC LIMIT ?
           )`,
        )
        .run(retention);
    },
    count() {
      const row = database
        .prepare('SELECT COUNT(*) AS count FROM resource_snapshots')
        .get() as { count: number };
      return row.count;
    },
    listRecent(limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > retention) {
        throw new RangeError('invalid resource history limit');
      }
      return (
        database
          .prepare(
            `SELECT snapshot_json FROM resource_snapshots
             ORDER BY id DESC LIMIT ?`,
          )
          .all(limit) as Array<{ snapshot_json: string }>
      ).map(
        (row) =>
          JSON.parse(row.snapshot_json) as ResourceSnapshot,
      );
    },
  };
}
