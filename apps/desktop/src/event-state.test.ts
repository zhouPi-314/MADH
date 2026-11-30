import type { EventEnvelope } from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import { mergeEvent } from './event-state.js';

function event(eventId: number): EventEnvelope {
  return {
    eventId,
    eventType: `diagnostic.event_${eventId}`,
    schemaVersion: '1.0',
    timestamp: '2026-11-27T06:00:00.000Z',
    correlationId: `corr-${eventId}`,
    causationId: null,
    taskId: null,
    agentInstanceId: null,
    roleId: null,
    source: 'ui-test',
    severity: 'info',
    payload: {},
    traceContext: {},
  };
}

describe('mergeEvent', () => {
  it('orders events by ID and ignores duplicate deliveries', () => {
    const current = [event(3), event(1)];

    expect(mergeEvent(current, event(2)).map((item) => item.eventId)).toEqual([
      1, 2, 3,
    ]);
    expect(
      mergeEvent([event(1), event(2)], event(2)).map((item) => item.eventId),
    ).toEqual([1, 2]);
  });
});
