import { describe, expect, it } from 'vitest';

import {
  EventEnvelopeSchema,
  MAX_EVENT_PAYLOAD_BYTES,
  type EventEnvelope,
} from './events.js';
import {
  DiagnosticPingRequestSchema,
  HealthResponseSchema,
} from './api.js';

const validEvent: EventEnvelope = {
  eventId: 1,
  eventType: 'diagnostic.ping',
  schemaVersion: '1.0',
  timestamp: '2026-11-27T05:15:00.000Z',
  correlationId: 'corr-1',
  causationId: null,
  taskId: null,
  agentInstanceId: null,
  roleId: null,
  source: 'contracts-test',
  severity: 'info',
  payload: { message: 'hello' },
  traceContext: {},
};

describe('EventEnvelopeSchema', () => {
  it('accepts a versioned diagnostic event', () => {
    expect(EventEnvelopeSchema.safeParse(validEvent).success).toBe(true);
  });

  it('rejects an event without an event type', () => {
    const { eventType: _eventType, ...withoutType } = validEvent;

    expect(EventEnvelopeSchema.safeParse(withoutType).success).toBe(false);
  });

  it('rejects an unknown severity', () => {
    expect(
      EventEnvelopeSchema.safeParse({ ...validEvent, severity: 'fatal' }).success,
    ).toBe(false);
  });

  it('rejects a payload larger than 64 KiB', () => {
    expect(
      EventEnvelopeSchema.safeParse({
        ...validEvent,
        payload: { text: 'x'.repeat(MAX_EVENT_PAYLOAD_BYTES + 1) },
      }).success,
    ).toBe(false);
  });
});

describe('API schemas', () => {
  it('accepts the public health response shape', () => {
    expect(
      HealthResponseSchema.safeParse({
        status: 'ok',
        service: 'madh-core',
        schemaVersion: '1.0',
        version: '0.1.0',
        uptimeSeconds: 1,
        database: {
          journalMode: 'wal',
          sqliteVersion: '3.53.2',
        },
        eventCount: 0,
      }).success,
    ).toBe(true);
  });

  it('rejects an empty diagnostic ping', () => {
    expect(DiagnosticPingRequestSchema.safeParse({ message: '   ' }).success).toBe(
      false,
    );
  });
});
