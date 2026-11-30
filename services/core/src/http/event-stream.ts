import type { EventEnvelope } from '@madh/contracts';
import type {
  FastifyReply,
  FastifyRequest,
} from 'fastify';

import type { EventStore } from '../persistence/event-store.js';
import {
  reject,
  SECURITY_HEADERS,
} from './security.js';

export interface EventBroker {
  publish(event: EventEnvelope): void;
  subscribe(listener: (event: EventEnvelope) => void): () => void;
  close(): void;
}

export function createEventBroker(
  onSubscriberError: (error: unknown) => void = () => undefined,
): EventBroker {
  const listeners = new Set<(event: EventEnvelope) => void>();

  return {
    publish(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          onSubscriberError(error);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      listeners.clear();
    },
  };
}

export function formatSseEvent(event: EventEnvelope): string {
  return `id: ${event.eventId}\nevent: ${event.eventType}\ndata: ${JSON.stringify(
    event,
  )}\n\n`;
}

function parseCursor(request: FastifyRequest): number | null {
  const header = request.headers['last-event-id'];
  const query = request.query as { after?: string } | undefined;
  const value = Array.isArray(header)
    ? header[0]
    : (header ?? query?.after ?? '0');
  const cursor = Number(value);
  return Number.isInteger(cursor) && cursor >= 0 ? cursor : null;
}

export function openEventStream(
  request: FastifyRequest,
  reply: FastifyReply,
  eventStore: EventStore,
  broker: EventBroker,
  heartbeatIntervalMs: number,
): FastifyReply {
  const cursor = parseCursor(request);
  if (cursor === null) {
    return reject(reply, 400, 'invalid_cursor', 'event cursor is invalid');
  }

  let lastEventId = cursor;
  let replaying = true;
  let closed = false;
  const pending: EventEnvelope[] = [];

  const emit = (event: EventEnvelope) => {
    if (closed || event.eventId <= lastEventId) {
      return;
    }

    lastEventId = event.eventId;
    reply.raw.write(formatSseEvent(event));
  };

  const unsubscribe = broker.subscribe((event) => {
    if (replaying) {
      pending.push(event);
    } else {
      emit(event);
    }
  });
  const replayTarget = eventStore.latestId();

  reply.hijack();
  reply.raw.writeHead(200, {
    ...SECURITY_HEADERS,
    'cache-control': 'no-cache, no-store',
    connection: 'keep-alive',
    'content-type': 'text/event-stream; charset=utf-8',
    'x-accel-buffering': 'no',
  });
  reply.raw.write('retry: 1500\n\n');

  let replayAfter = cursor;
  while (replayAfter < replayTarget) {
    const batch = eventStore.listAfter(
      replayAfter,
      Math.min(1_000, replayTarget - replayAfter),
    );
    if (batch.length === 0) {
      break;
    }
    for (const event of batch) {
      emit(event);
    }
    replayAfter = batch[batch.length - 1]?.eventId ?? replayAfter;
  }

  replaying = false;
  for (const event of pending.sort(
    (left, right) => left.eventId - right.eventId,
  )) {
    emit(event);
  }

  const heartbeat = setInterval(() => {
    if (!closed) {
      reply.raw.write(': heartbeat\n\n');
    }
  }, heartbeatIntervalMs);
  heartbeat.unref();

  const cleanup = () => {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };

  reply.raw.once('close', cleanup);
  reply.raw.once('error', cleanup);
  request.raw.once('aborted', cleanup);

  return reply;
}
