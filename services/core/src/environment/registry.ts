import {
  EnvironmentSnapshotSchema,
  EnvironmentToolRecordSchema,
  type EnvironmentSnapshot,
  type EnvironmentSnapshotCapability,
  type EnvironmentToolRecord,
} from '@madh/contracts';

import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';

interface EnvironmentToolRow {
  record_json: string;
}

export interface EnvironmentRegistryStore {
  replace(records: EnvironmentToolRecord[]): EnvironmentSnapshot;
  list(): EnvironmentToolRecord[];
  get(toolId: string): EnvironmentToolRecord | null;
  capabilities(): EnvironmentSnapshotCapability[];
  lastDetectedAt(): string | null;
  close(): void;
}

function snapshot(
  store: Pick<EnvironmentRegistryStore, 'list' | 'capabilities' | 'lastDetectedAt'>,
): EnvironmentSnapshot {
  return EnvironmentSnapshotSchema.parse({
    schemaVersion: '1.0',
    lastDetectedAt: store.lastDetectedAt(),
    tools: store.list(),
    capabilities: store.capabilities(),
  });
}

export function createEnvironmentRegistryStore(
  database: DatabaseHandle,
): EnvironmentRegistryStore {
  migrate(database);

  const list = (): EnvironmentToolRecord[] => {
    const rows = database
      .prepare(
        'SELECT record_json FROM environment_tools ORDER BY category, display_name, id',
      )
      .all() as EnvironmentToolRow[];
    return rows.map((row) =>
      EnvironmentToolRecordSchema.parse(JSON.parse(row.record_json)),
    );
  };

  const get = (toolId: string): EnvironmentToolRecord | null => {
    const row = database
      .prepare(
        'SELECT record_json FROM environment_tools WHERE id = ?',
      )
      .get(toolId) as EnvironmentToolRow | undefined;
    return row
      ? EnvironmentToolRecordSchema.parse(JSON.parse(row.record_json))
      : null;
  };

  const capabilities = (): EnvironmentSnapshotCapability[] => {
    const combined = new Map<
      string,
      EnvironmentSnapshotCapability & { toolIds: Set<string> }
    >();
    for (const tool of list()) {
      for (const capability of tool.capabilities) {
        const current = combined.get(capability.id) ?? {
          id: capability.id,
          name: capability.name,
          supported: false,
          evidence: [],
          toolIds: new Set<string>(),
        };
        current.supported ||= capability.supported;
        current.toolIds.add(tool.id);
        combined.set(capability.id, current);
      }
    }
    return [...combined.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((capability) => ({
        id: capability.id,
        name: capability.name,
        supported: capability.supported,
        evidence: [...capability.toolIds].sort(),
      }));
  };

  const lastDetectedAt = (): string | null => {
    const row = database
      .prepare(
        'SELECT MAX(detected_at) AS detectedAt FROM environment_tools',
      )
      .get() as { detectedAt: string | null };
    return row.detectedAt;
  };

  const store: EnvironmentRegistryStore = {
    replace(records) {
      const parsed = records.map((record) =>
        EnvironmentToolRecordSchema.parse(record),
      );
      database.transaction(() => {
        database.prepare('DELETE FROM environment_tools').run();
        const insert = database.prepare(`
          INSERT INTO environment_tools (
            id, display_name, category, state, installed, executable,
            version_compatible, runnable, selected_path, version,
            detected_at, record_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const record of parsed) {
          insert.run(
            record.id,
            record.displayName,
            record.category,
            record.state,
            record.installed ? 1 : 0,
            record.executable ? 1 : 0,
            record.versionCompatible === null
              ? null
              : record.versionCompatible
                ? 1
                : 0,
            record.runnable === null ? null : record.runnable ? 1 : 0,
            record.selectedPath,
            record.version,
            record.detectedAt,
            JSON.stringify(record),
          );
        }
      })();
      return snapshot(store);
    },

    list,
    get,
    capabilities,
    lastDetectedAt,

    close() {
      database.close();
    },
  };

  return store;
}
