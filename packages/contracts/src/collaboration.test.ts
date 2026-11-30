import { describe, expect, it } from 'vitest';

import {
  AgentMessageRequestSchema,
  CollaborationMessageSchema,
} from './collaboration.js';

const observedAt = '2026-11-28T08:00:00.000Z';

describe('CollaborationMessageSchema', () => {
  it('preserves an Agent message only with an Agent identity', () => {
    expect(
      CollaborationMessageSchema.parse({
        eventId: 10,
        projectId: 'project.madh',
        taskId: 'task.api',
        roleId: null,
        authorAgentId: 'agent.codex',
        sourceType: 'agent',
        messageType: 'collaboration.agent_message',
        content: 'Implementation is ready for review.',
        severity: 'info',
        timestamp: observedAt,
        rawPayload: { content: 'Implementation is ready for review.' },
      }),
    ).toMatchObject({
      sourceType: 'agent',
      authorAgentId: 'agent.codex',
    });
  });

  it('rejects Agent speech without an Agent identity', () => {
    expect(() =>
      CollaborationMessageSchema.parse({
        eventId: 11,
        projectId: 'project.madh',
        taskId: null,
        roleId: null,
        authorAgentId: null,
        sourceType: 'agent',
        messageType: 'collaboration.agent_message',
        content: 'Pretend speech',
        severity: 'info',
        timestamp: observedAt,
        rawPayload: {},
      }),
    ).toThrow(/agent message requires an Agent identity/i);
  });
});

describe('AgentMessageRequestSchema', () => {
  it('requires an adapter-authenticated Agent identity', () => {
    expect(() =>
      AgentMessageRequestSchema.parse({
        projectId: 'project.madh',
        authorAgentId: 'agent.codex',
        content: 'Message',
        adapterVerified: false,
      }),
    ).toThrow(/adapter verification/i);
  });
});
