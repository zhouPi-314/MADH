import {
  AgentRecordSchema,
  RoleRecordSchema,
  type AgentCapability,
  type AgentRecord,
  type RoleBinding,
  type RoleRecord,
} from '@madh/contracts';

import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';

interface AgentRow {
  id: string;
  display_name: string;
  provider: string;
  kind: AgentRecord['kind'];
  adapter_id: string;
  source: string;
  version: string | null;
  install_location: string | null;
  endpoint: string | null;
  auth_status: AgentRecord['authStatus'];
  verification_level: AgentRecord['verificationLevel'];
  health: AgentRecord['health'];
  cost_class: AgentRecord['costClass'];
  last_checked_at: string;
}

export interface AgentRegistryStore {
  upsert(result: AgentRecord): AgentRecord;
  list(): AgentRecord[];
  get(agentId: string): AgentRecord | null;
  replaceCapabilities(agentId: string, capabilities: AgentCapability[]): void;
  upsertRole(role: RoleRecord): RoleRecord;
  listRoles(): RoleRecord[];
  setRoleBinding(binding: RoleBinding): RoleBinding;
  listRoleBindings(): RoleBinding[];
  close(): void;
}

function rowToAgent(
  database: DatabaseHandle,
  row: AgentRow,
): AgentRecord {
  const capabilities = database
    .prepare(
      'SELECT capability_id AS id, name, supported, evidence FROM agent_capabilities WHERE agent_id = ? ORDER BY capability_id',
    )
    .all(row.id) as Array<{
    id: string;
    name: string;
    supported: number;
    evidence: string;
  }>;
  const evidence = database
    .prepare(
      'SELECT kind, source, summary, observed_at AS observedAt FROM agent_evidence WHERE agent_id = ? ORDER BY sequence',
    )
    .all(row.id) as AgentRecord['evidence'];

  return AgentRecordSchema.parse({
    id: row.id,
    displayName: row.display_name,
    provider: row.provider,
    kind: row.kind,
    adapterId: row.adapter_id,
    source: row.source,
    version: row.version,
    installLocation: row.install_location,
    endpoint: row.endpoint,
    authStatus: row.auth_status,
    verificationLevel: row.verification_level,
    health: row.health,
    costClass: row.cost_class,
    capabilities: capabilities.map((item) => ({
      ...item,
      supported: item.supported === 1,
    })),
    evidence,
    lastCheckedAt: row.last_checked_at,
  });
}

export function createAgentRegistryStore(
  database: DatabaseHandle,
): AgentRegistryStore {
  migrate(database);

  const get = (agentId: string): AgentRecord | null => {
    const row = database
      .prepare('SELECT * FROM agents WHERE id = ?')
      .get(agentId) as AgentRow | undefined;
    return row ? rowToAgent(database, row) : null;
  };

  return {
    upsert(result) {
      const record = AgentRecordSchema.parse(result);
      database.transaction(() => {
        database
          .prepare(`
            INSERT INTO agents (
              id, display_name, provider, kind, adapter_id, source, version,
              install_location, endpoint, auth_status, verification_level,
              health, cost_class, last_checked_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              display_name = excluded.display_name,
              provider = excluded.provider,
              kind = excluded.kind,
              adapter_id = excluded.adapter_id,
              source = excluded.source,
              version = excluded.version,
              install_location = excluded.install_location,
              endpoint = excluded.endpoint,
              auth_status = excluded.auth_status,
              verification_level = excluded.verification_level,
              health = excluded.health,
              cost_class = excluded.cost_class,
              last_checked_at = excluded.last_checked_at
          `)
          .run(
            record.id,
            record.displayName,
            record.provider,
            record.kind,
            record.adapterId,
            record.source,
            record.version,
            record.installLocation,
            record.endpoint,
            record.authStatus,
            record.verificationLevel,
            record.health,
            record.costClass,
            record.lastCheckedAt,
          );

        database
          .prepare('DELETE FROM agent_capabilities WHERE agent_id = ?')
          .run(record.id);
        database
          .prepare('DELETE FROM agent_evidence WHERE agent_id = ?')
          .run(record.id);

        const insertCapability = database.prepare(
          'INSERT INTO agent_capabilities (agent_id, capability_id, name, supported, evidence) VALUES (?, ?, ?, ?, ?)',
        );
        for (const capability of record.capabilities) {
          insertCapability.run(
            record.id,
            capability.id,
            capability.name,
            capability.supported ? 1 : 0,
            capability.evidence,
          );
        }

        const insertEvidence = database.prepare(
          'INSERT INTO agent_evidence (agent_id, sequence, kind, source, summary, observed_at) VALUES (?, ?, ?, ?, ?, ?)',
        );
        record.evidence.forEach((item, index) => {
          insertEvidence.run(
            record.id,
            index,
            item.kind,
            item.source,
            item.summary,
            item.observedAt,
          );
        });
      })();
      return get(record.id) as AgentRecord;
    },

    list() {
      const rows = database
        .prepare('SELECT * FROM agents ORDER BY display_name, id')
        .all() as AgentRow[];
      return rows.map((row) => rowToAgent(database, row));
    },

    get,

    replaceCapabilities(agentId, capabilities) {
      if (!get(agentId)) {
        throw new Error(`unknown Agent: ${agentId}`);
      }
      database.transaction(() => {
        database
          .prepare('DELETE FROM agent_capabilities WHERE agent_id = ?')
          .run(agentId);
        const insert = database.prepare(
          'INSERT INTO agent_capabilities (agent_id, capability_id, name, supported, evidence) VALUES (?, ?, ?, ?, ?)',
        );
        for (const item of capabilities) {
          insert.run(
            agentId,
            item.id,
            item.name,
            item.supported ? 1 : 0,
            item.evidence,
          );
        }
      })();
    },

    upsertRole(role) {
      const record = RoleRecordSchema.parse(role);
      database
        .prepare(`
          INSERT INTO roles (id, name, description, permissions_json)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            description = excluded.description,
            permissions_json = excluded.permissions_json
        `)
        .run(
          record.id,
          record.name,
          record.description,
          JSON.stringify(record.permissions),
        );
      return record;
    },

    listRoles() {
      const rows = database
        .prepare(
          'SELECT id, name, description, permissions_json FROM roles ORDER BY name, id',
        )
        .all() as Array<{
        id: string;
        name: string;
        description: string;
        permissions_json: string;
      }>;
      return rows.map((row) =>
        RoleRecordSchema.parse({
          id: row.id,
          name: row.name,
          description: row.description,
          permissions: JSON.parse(row.permissions_json) as string[],
        }),
      );
    },

    setRoleBinding(binding) {
      database
        .prepare(`
          INSERT INTO role_bindings (role_id, agent_id, enabled)
          VALUES (?, ?, ?)
          ON CONFLICT(role_id, agent_id) DO UPDATE SET enabled = excluded.enabled
        `)
        .run(binding.roleId, binding.agentId, binding.enabled ? 1 : 0);
      return binding;
    },

    listRoleBindings() {
      const rows = database
        .prepare(
          'SELECT role_id AS roleId, agent_id AS agentId, enabled FROM role_bindings ORDER BY role_id, agent_id',
        )
        .all() as Array<{ roleId: string; agentId: string; enabled: number }>;
      return rows.map((row) => ({
        roleId: row.roleId,
        agentId: row.agentId,
        enabled: row.enabled === 1,
      }));
    },

    close() {
      database.close();
    },
  };
}
