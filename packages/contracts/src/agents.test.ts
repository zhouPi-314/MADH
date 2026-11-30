import { describe, expect, it } from 'vitest';

import {
  AgentRecordSchema,
  RoleBindingSchema,
  RoleRecordSchema,
  type AgentRecord,
} from './agents.js';

const now = '2026-11-27T06:30:00.000Z';

const validAgent: AgentRecord = {
  id: 'agent.example-cli',
  displayName: 'Example CLI',
  provider: 'Example',
  kind: 'cli',
  adapterId: 'cli-process',
  source: 'user-descriptor',
  version: '1.2.3',
  installLocation: 'C:\\Tools\\example.exe',
  endpoint: null,
  authStatus: 'authenticated',
  verificationLevel: 'callable',
  health: 'healthy',
  costClass: 'unknown',
  capabilities: [
    {
      id: 'developer.code',
      name: 'Code assistance',
      supported: true,
      evidence: 'Official app-server configuration probe',
    },
  ],
  evidence: [
    {
      kind: 'file',
      source: 'C:\\Tools\\example.exe',
      summary: 'Executable exists',
      observedAt: now,
    },
    {
      kind: 'process',
      source: 'C:\\Tools\\example.exe --version',
      summary: 'Version probe exited 0',
      observedAt: now,
    },
    {
      kind: 'protocol',
      source: 'example app-server --print-startup-config',
      summary: 'Official protocol startup configuration loaded',
      observedAt: now,
    },
  ],
  lastCheckedAt: now,
};

describe('AgentRecordSchema', () => {
  it('accepts a callable Agent with protocol evidence', () => {
    expect(AgentRecordSchema.safeParse(validAgent).success).toBe(true);
  });

  it('rejects callable status without protocol evidence', () => {
    expect(
      AgentRecordSchema.safeParse({
        ...validAgent,
        evidence: validAgent.evidence.filter(
          (item) => item.kind !== 'protocol',
        ),
      }).success,
    ).toBe(false);
  });

  it('rejects authenticated status when authentication is unknown', () => {
    expect(
      AgentRecordSchema.safeParse({
        ...validAgent,
        authStatus: 'unknown',
      }).success,
    ).toBe(false);
  });
});

describe('role contracts', () => {
  it('keeps roles and Agent bindings structurally separate', () => {
    const role = {
      id: 'role.reviewer',
      name: 'Reviewer',
      description: 'Reviews implementation evidence',
      permissions: ['task.review', 'artifact.read'],
    };
    const binding = {
      roleId: role.id,
      agentId: validAgent.id,
      enabled: true,
    };

    expect(RoleRecordSchema.safeParse(role).success).toBe(true);
    expect(RoleBindingSchema.safeParse(binding).success).toBe(true);
  });
});
