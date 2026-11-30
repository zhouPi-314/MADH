import { z } from 'zod';

export const MAX_EVENT_PAYLOAD_BYTES = 64 * 1024;

export type TrustLevel = 'actual' | 'estimated' | 'unavailable';

export interface EventEnvelope<T = unknown> {
  eventId: number;
  eventType: string;
  schemaVersion: '1.0';
  timestamp: string;
  correlationId: string;
  causationId: string | null;
  taskId: string | null;
  agentInstanceId: string | null;
  roleId: string | null;
  source: string;
  severity: 'debug' | 'info' | 'warning' | 'error';
  payload: T;
  traceContext: Record<string, string>;
}

export type NewEvent<T = unknown> = Omit<EventEnvelope<T>, 'eventId'>;

const eventTypePattern = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9_-]*)+$/;

export const EventEnvelopeSchema: z.ZodType<EventEnvelope> = z
  .object({
    eventId: z.number().int().positive(),
    eventType: z.string().min(3).max(128).regex(eventTypePattern),
    schemaVersion: z.literal('1.0'),
    timestamp: z.string().datetime({ offset: true }),
    correlationId: z.string().min(1).max(128),
    causationId: z.string().min(1).max(128).nullable(),
    taskId: z.string().min(1).max(128).nullable(),
    agentInstanceId: z.string().min(1).max(128).nullable(),
    roleId: z.string().min(1).max(128).nullable(),
    source: z.string().min(1).max(128),
    severity: z.enum(['debug', 'info', 'warning', 'error']),
    payload: z.unknown(),
    traceContext: z.record(z.string(), z.string()),
  })
  .strict()
  .superRefine((value, context) => {
    let serialized: string | undefined;

    try {
      serialized = JSON.stringify(value.payload);
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['payload'],
        message: 'payload must be JSON serializable',
      });
      return;
    }

    if (serialized === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['payload'],
        message: 'payload must be JSON serializable',
      });
      return;
    }

    if (new TextEncoder().encode(serialized).byteLength > MAX_EVENT_PAYLOAD_BYTES) {
      context.addIssue({
        code: 'custom',
        path: ['payload'],
        message: `payload exceeds ${MAX_EVENT_PAYLOAD_BYTES} bytes`,
      });
    }
  });
