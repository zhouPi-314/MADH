import {
  EventEnvelopeSchema,
  type EventEnvelope,
  type NewEvent,
} from '@madh/contracts';

import type { DatabaseHandle } from './database.js';
import { migrate } from './migrations.js';

interface EventRow {
  event_id: number;
  event_type: string;
  schema_version: '1.0';
  occurred_at: string;
  correlation_id: string;
  causation_id: string | null;
  task_id: string | null;
  agent_instance_id: string | null;
  role_id: string | null;
  source: string;
  severity: EventEnvelope['severity'];
  payload_json: string;
  trace_context_json: string;
}

export interface EventStore {
  append(input: NewEvent): EventEnvelope;
  listAfter(eventId: number, limit: number): EventEnvelope[];
  latestId(): number;
  close(): void;
}

function rowToEvent(row: EventRow): EventEnvelope {
  return EventEnvelopeSchema.parse({
    eventId: row.event_id,
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    timestamp: row.occurred_at,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    taskId: row.task_id,
    agentInstanceId: row.agent_instance_id,
    roleId: row.role_id,
    source: row.source,
    severity: row.severity,
    payload: JSON.parse(row.payload_json) as unknown,
    traceContext: JSON.parse(row.trace_context_json) as Record<string, string>,
  });
}

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer`);
  }
}

export function createEventStore(database: DatabaseHandle): EventStore {
  migrate(database);

  return {
    append(input) {
      const candidate = EventEnvelopeSchema.parse({
        ...input,
        eventId: 1,
      });

      const insert = database.prepare(`
        INSERT INTO event_log (
          event_type,
          schema_version,
          occurred_at,
          correlation_id,
          causation_id,
          task_id,
          agent_instance_id,
          role_id,
          source,
          severity,
          payload_json,
          trace_context_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const selectById = database.prepare(
        'SELECT * FROM event_log WHERE event_id = ?',
      );

      return database.transaction(() => {
        const result = insert.run(
          candidate.eventType,
          candidate.schemaVersion,
          candidate.timestamp,
          candidate.correlationId,
          candidate.causationId,
          candidate.taskId,
          candidate.agentInstanceId,
          candidate.roleId,
          candidate.source,
          candidate.severity,
          JSON.stringify(candidate.payload),
          JSON.stringify(candidate.traceContext),
        );
        const row = selectById.get(result.lastInsertRowid) as
          | EventRow
          | undefined;
        if (!row) {
          throw new Error('inserted event could not be read back');
        }
        return rowToEvent(row);
      })();
    },

    listAfter(eventId, limit) {
      assertNonNegativeInteger(eventId, 'eventId');
      if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
        throw new RangeError('limit must be an integer between 1 and 1000');
      }

      const rows = database
        .prepare(
          'SELECT * FROM event_log WHERE event_id > ? ORDER BY event_id ASC LIMIT ?',
        )
        .all(eventId, limit) as EventRow[];

      return rows.map(rowToEvent);
    },

    latestId() {
      const row = database
        .prepare('SELECT COALESCE(MAX(event_id), 0) AS id FROM event_log')
        .get() as { id: number };
      return row.id;
    },

    close() {
      database.close();
    },
  };
}
