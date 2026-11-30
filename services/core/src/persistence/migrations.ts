import type { DatabaseHandle } from './database.js';

interface Migration {
  version: number;
  up(database: DatabaseHandle): void;
}

const migrations: Migration[] = [
  {
    version: 1,
    up(database) {
      database.exec(`
        CREATE TABLE event_log (
          event_id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_type TEXT NOT NULL,
          schema_version TEXT NOT NULL,
          occurred_at TEXT NOT NULL,
          correlation_id TEXT NOT NULL,
          causation_id TEXT,
          task_id TEXT,
          agent_instance_id TEXT,
          role_id TEXT,
          source TEXT NOT NULL,
          severity TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          trace_context_json TEXT NOT NULL
        ) STRICT;

        CREATE INDEX event_log_occurred_at_idx
          ON event_log (occurred_at);
      `);
    },
  },
  {
    version: 2,
    up(database) {
      database.exec(`
        CREATE TABLE agents (
          id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          provider TEXT NOT NULL,
          kind TEXT NOT NULL,
          adapter_id TEXT NOT NULL,
          source TEXT NOT NULL,
          version TEXT,
          install_location TEXT,
          endpoint TEXT,
          auth_status TEXT NOT NULL,
          verification_level TEXT NOT NULL,
          health TEXT NOT NULL,
          cost_class TEXT NOT NULL,
          last_checked_at TEXT NOT NULL
        ) STRICT;

        CREATE TABLE agent_capabilities (
          agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
          capability_id TEXT NOT NULL,
          name TEXT NOT NULL,
          supported INTEGER NOT NULL CHECK (supported IN (0, 1)),
          evidence TEXT NOT NULL,
          PRIMARY KEY (agent_id, capability_id)
        ) STRICT;

        CREATE TABLE agent_evidence (
          agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
          sequence INTEGER NOT NULL,
          kind TEXT NOT NULL,
          source TEXT NOT NULL,
          summary TEXT NOT NULL,
          observed_at TEXT NOT NULL,
          PRIMARY KEY (agent_id, sequence)
        ) STRICT;

        CREATE TABLE roles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          permissions_json TEXT NOT NULL
        ) STRICT;

        CREATE TABLE role_bindings (
          role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
          agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
          enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
          PRIMARY KEY (role_id, agent_id)
        ) STRICT;
      `);
    },
  },
  {
    version: 3,
    up(database) {
      database.exec(`
        CREATE TABLE environment_tools (
          id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          category TEXT NOT NULL,
          state TEXT NOT NULL,
          installed INTEGER NOT NULL CHECK (installed IN (0, 1)),
          executable INTEGER NOT NULL CHECK (executable IN (0, 1)),
          version_compatible INTEGER CHECK (version_compatible IN (0, 1)),
          runnable INTEGER CHECK (runnable IN (0, 1)),
          selected_path TEXT,
          version TEXT,
          detected_at TEXT NOT NULL,
          record_json TEXT NOT NULL
        ) STRICT;

        CREATE INDEX environment_tools_category_idx
          ON environment_tools (category, state);
        CREATE INDEX environment_tools_detected_at_idx
          ON environment_tools (detected_at);
      `);
    },
  },
  {
    version: 4,
    up(database) {
      database.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          record_json TEXT NOT NULL
        ) STRICT;

        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          parent_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL,
          priority TEXT NOT NULL,
          weight INTEGER NOT NULL CHECK (weight BETWEEN 1 AND 100),
          completion REAL NOT NULL CHECK (completion BETWEEN 0 AND 1),
          updated_at TEXT NOT NULL,
          record_json TEXT NOT NULL
        ) STRICT;

        CREATE INDEX tasks_project_status_idx
          ON tasks (project_id, status);
        CREATE INDEX tasks_project_updated_idx
          ON tasks (project_id, updated_at);

        CREATE TABLE task_dependencies (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          depends_on_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          PRIMARY KEY (task_id, depends_on_task_id),
          CHECK (task_id <> depends_on_task_id)
        ) STRICT;

        CREATE INDEX task_dependencies_prerequisite_idx
          ON task_dependencies (depends_on_task_id);
      `);
    },
  },
  {
    version: 5,
    up(database) {
      database.exec(`
        CREATE TABLE budget_state (
          id TEXT PRIMARY KEY,
          state_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 6,
    up(database) {
      database.exec(`
        CREATE TABLE resource_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          captured_at TEXT NOT NULL,
          snapshot_json TEXT NOT NULL
        ) STRICT;

        CREATE INDEX resource_snapshots_captured_at_idx
          ON resource_snapshots (captured_at);
      `);
    },
  },
  {
    version: 7,
    up(database) {
      database.exec(`
        CREATE TABLE secure_credentials (
          key TEXT PRIMARY KEY,
          encrypted_value TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 8,
    up(database) {
      database.exec(`
        ALTER TABLE tasks
          ADD COLUMN revision INTEGER NOT NULL DEFAULT 0
          CHECK (revision >= 0);
      `);
      const rows = database
        .prepare('SELECT id, record_json FROM tasks')
        .all() as Array<{ id: string; record_json: string }>;
      const update = database.prepare(
        'UPDATE tasks SET revision = ?, record_json = ? WHERE id = ?',
      );
      for (const row of rows) {
        const record = JSON.parse(row.record_json) as Record<string, unknown>;
        record.revision = 0;
        update.run(0, JSON.stringify(record), row.id);
      }
    },
  },
  {
    version: 9,
    up(database) {
      database.exec(`
        CREATE TABLE execution_sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          agent_id TEXT NOT NULL,
          adapter_id TEXT NOT NULL,
          status TEXT NOT NULL,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          task_revision INTEGER NOT NULL CHECK (task_revision >= 0),
          record_json TEXT NOT NULL
        ) STRICT;

        CREATE INDEX execution_sessions_task_idx
          ON execution_sessions (project_id, task_id, started_at DESC);
        CREATE INDEX execution_sessions_status_idx
          ON execution_sessions (status, started_at);
      `);
    },
  },
  {
    version: 10,
    up(database) {
      database.exec(`
        CREATE TABLE decisions (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          task_id TEXT,
          strategy TEXT NOT NULL,
          strategy_used TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          record_json TEXT NOT NULL
        ) STRICT;

        CREATE INDEX decisions_project_created_idx
          ON decisions (project_id, created_at DESC);
        CREATE INDEX decisions_task_created_idx
          ON decisions (task_id, created_at DESC);
      `);
    },
  },
  {
    version: 11,
    up(database) {
      database.exec(`
        CREATE TABLE plugin_installations (
          id TEXT PRIMARY KEY,
          version TEXT NOT NULL,
          manifest_json TEXT NOT NULL,
          status TEXT NOT NULL,
          package_digest TEXT NOT NULL,
          install_path TEXT NOT NULL,
          granted_permissions_json TEXT NOT NULL,
          installed_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;

        CREATE INDEX plugin_installations_status_idx
          ON plugin_installations (status, updated_at DESC);
      `);
    },
  },
  {
    version: 12,
    up(database) {
      database.exec(`
        ALTER TABLE projects
          ADD COLUMN workspace_root TEXT;
      `);
      const rows = database
        .prepare('SELECT id, record_json FROM projects')
        .all() as Array<{ id: string; record_json: string }>;
      const update = database.prepare(
        'UPDATE projects SET workspace_root = ?, record_json = ? WHERE id = ?',
      );
      for (const row of rows) {
        const record = JSON.parse(row.record_json) as Record<string, unknown>;
        record.workspaceRoot ??= null;
        update.run(record.workspaceRoot as string | null, JSON.stringify(record), row.id);
      }
    },
  },
];

export const LATEST_SCHEMA_VERSION =
  migrations[migrations.length - 1]?.version ?? 0;

export function migrate(database: DatabaseHandle): { version: number } {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);

  const current = database
    .prepare(
      'SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations',
    )
    .get() as { version: number };

  for (const migration of migrations) {
    if (migration.version <= current.version) {
      continue;
    }

    database.transaction(() => {
      migration.up(database);
      database
        .prepare(
          'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
        )
        .run(migration.version, new Date().toISOString());
    })();
  }

  const version = database
    .prepare('SELECT MAX(version) AS version FROM schema_migrations')
    .get() as { version: number };

  return { version: version.version };
}
