import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { AgentRecord, RoleBinding, RoleRecord } from '@madh/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import { createAgentRegistryStore } from './registry.js';

const temporaryDirectories: string[] = [];

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-agent-registry-'));
  temporaryDirectories.push(directory);
  return directory;
}

function agent(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: 'agent.example',
    displayName: 'Example Agent',
    provider: 'Example',
    kind: 'cli',
    adapterId: 'cli-process',
    source: 'test',
    version: '1.0.0',
    installLocation: 'C:\\Tools\\example.exe',
    endpoint: null,
    authStatus: 'unknown',
    verificationLevel: 'executable',
    health: 'healthy',
    costClass: 'unknown',
    capabilities: [],
    evidence: [
      {
        kind: 'file',
        source: 'C:\\Tools\\example.exe',
        summary: 'exists',
        observedAt: '2026-11-27T06:40:00.000Z',
      },
    ],
    lastCheckedAt: '2026-11-27T06:40:00.000Z',
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('AgentRegistryStore', () => {
  it('upserts by stable ID and replaces stale capabilities and evidence', async () => {
    const directory = await tempDirectory();
    const database = openDatabase(directory);
    const store = createAgentRegistryStore(database);
    try {
      store.upsert(agent());
      const updated = store.upsert(
        agent({
          version: '2.0.0',
          capabilities: [
            {
              id: 'image',
              name: 'Images',
              supported: true,
              evidence: 'version output',
            },
          ],
        }),
      );
      expect(updated.version).toBe('2.0.0');
      expect(store.list()).toHaveLength(1);
      expect(updated.capabilities.map((item) => item.id)).toEqual(['image']);
      expect(updated.evidence.map((item) => item.kind)).toEqual(['file']);
    } finally {
      store.close();
    }
  });

  it('persists Agents, roles, and bindings across reopen', async () => {
    const directory = await tempDirectory();
    const database = openDatabase(directory);
    const store = createAgentRegistryStore(database);
    const role: RoleRecord = {
      id: 'role.reviewer',
      name: 'Reviewer',
      description: 'Reviews work',
      permissions: ['task.review'],
    };
    const binding: RoleBinding = {
      roleId: role.id,
      agentId: 'agent.example',
      enabled: true,
    };
    store.upsert(agent());
    store.upsertRole(role);
    store.setRoleBinding(binding);
    store.close();

    const reopened = openDatabase(directory);
    const reopenedStore = createAgentRegistryStore(reopened);
    try {
      expect(reopenedStore.get('agent.example')?.displayName).toBe(
        'Example Agent',
      );
      expect(reopenedStore.listRoles()).toEqual([role]);
      expect(reopenedStore.listRoleBindings()).toEqual([binding]);
    } finally {
      reopenedStore.close();
    }
  });
});
