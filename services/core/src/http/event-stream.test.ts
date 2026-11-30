import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EventEnvelope } from '@madh/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { buildApp, type ServiceConfig } from './app.js';
import { createEventBroker, formatSseEvent } from './event-stream.js';
import { openDatabase } from '../persistence/database.js';
import { createEventStore } from '../persistence/event-store.js';

const bootstrapToken = 'stream-bootstrap-token-for-tests';
const temporaryDirectories: string[] = [];

function sampleEvent(eventId: number): EventEnvelope {
  return {
    eventId,
    eventType: 'task.created',
    schemaVersion: '1.0',
    timestamp: '2026-11-27T05:40:00.000Z',
    correlationId: `corr-${eventId}`,
    causationId: null,
    taskId: null,
    agentInstanceId: null,
    roleId: null,
    source: 'event-stream-test',
    severity: 'info',
    payload: { message: 'line one\nline two' },
    traceContext: {},
  };
}

async function createApp(): Promise<{
  app: FastifyInstance;
  baseUrl: string;
}> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-sse-'));
  temporaryDirectories.push(directory);
  const uiDirectory = path.join(directory, 'ui');
  await mkdir(uiDirectory, { recursive: true });
  await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');

  const config: ServiceConfig = {
    host: '127.0.0.1',
    port: 0,
    dataDirectory: path.join(directory, 'data'),
    uiDirectory,
    bootstrapToken,
    parentPid: null,
  };
  const app = await buildApp(config, {
    sseHeartbeatIntervalMs: 50,
    sseReplayBatchSize: 2,
  });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });

  return { app, baseUrl: address.replace(/\/$/, '') };
}

async function login(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/bootstrap?token=${bootstrapToken}`, {
    redirect: 'manual',
  });
  expect(response.status).toBe(302);
  const cookie = response.headers.get('set-cookie');
  expect(cookie).not.toBeNull();
  return String(cookie).split(';')[0] as string;
}

async function ping(baseUrl: string, cookie: string, message: string) {
  const response = await fetch(`${baseUrl}/api/v1/diagnostics/ping`, {
    method: 'POST',
    headers: {
      cookie,
      origin: baseUrl,
      'x-madh-request': '1',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message }),
  });

  expect(response.status).toBe(201);
  return (await response.json()) as EventEnvelope;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('formatSseEvent', () => {
  it('formats a single event with id, event type, and JSON data', () => {
    expect(formatSseEvent(sampleEvent(9))).toBe(
      'id: 9\nevent: task.created\ndata: {"eventId":9,"eventType":"task.created","schemaVersion":"1.0","timestamp":"2026-11-27T05:40:00.000Z","correlationId":"corr-9","causationId":null,"taskId":null,"agentInstanceId":null,"roleId":null,"source":"event-stream-test","severity":"info","payload":{"message":"line one\\nline two"},"traceContext":{}}\n\n',
    );
  });
});

describe('createEventBroker', () => {
  it('isolates a failing subscriber from other subscribers', () => {
    const broker = createEventBroker();
    const received: number[] = [];
    broker.subscribe(() => {
      throw new Error('broken subscriber');
    });
    broker.subscribe((event) => {
      received.push(event.eventId);
    });

    expect(() => broker.publish(sampleEvent(7))).not.toThrow();
    expect(received).toEqual([7]);
    broker.close();
  });
});

describe('SSE route', () => {
  it('replays after Last-Event-ID, receives live events, and emits heartbeats', async () => {
    const { app, baseUrl } = await createApp();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4_000);

    try {
      const cookie = await login(baseUrl);
      await ping(baseUrl, cookie, 'one');
      await ping(baseUrl, cookie, 'two');
      await ping(baseUrl, cookie, 'three');
      await ping(baseUrl, cookie, 'four');

      const response = await fetch(
        `${baseUrl}/api/v1/events/stream`,
        {
          headers: {
            cookie,
            'last-event-id': '2',
          },
          signal: controller.signal,
        },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain(
        'text/event-stream',
      );

      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      const decoder = new TextDecoder();
      let buffer = '';

      await ping(baseUrl, cookie, 'live');

      while (
        !buffer.includes('id: 6') ||
        !buffer.includes(': heartbeat')
      ) {
        const chunk = await reader?.read();
        if (chunk?.done) {
          break;
        }
        buffer += decoder.decode(chunk?.value, { stream: true });
      }

      const ids = [...buffer.matchAll(/^id: (\d+)$/gm)].map((match) =>
        Number(match[1]),
      );
      expect(ids).toEqual([3, 4, 5, 6]);
      expect(new Set(ids).size).toBe(ids.length);
      expect(buffer).toContain(': heartbeat\n\n');

      const status = await fetch(`${baseUrl}/api/v1/status`, {
        headers: { cookie },
      });
      expect(await status.json()).toMatchObject({ eventCount: 6 });
    } finally {
      clearTimeout(timeout);
      controller.abort();
      await app.close();
    }
  });

  it('replays more than one storage page without skipping events', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'madh-sse-pages-'));
    temporaryDirectories.push(directory);
    const uiDirectory = path.join(directory, 'ui');
    await mkdir(uiDirectory, { recursive: true });
    await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');

    const database = openDatabase(path.join(directory, 'data'));
    const eventStore = createEventStore(database);
    const config: ServiceConfig = {
      host: '127.0.0.1',
      port: 0,
      dataDirectory: path.join(directory, 'data'),
      uiDirectory,
      bootstrapToken,
      parentPid: null,
    };
    const app = await buildApp(config, {
      database,
      eventStore,
      sseHeartbeatIntervalMs: 50,
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    try {
      const insert = database.prepare(`
        INSERT INTO event_log (
          event_type, schema_version, occurred_at, correlation_id,
          causation_id, task_id, agent_instance_id, role_id, source,
          severity, payload_json, trace_context_json
        ) VALUES (?, '1.0', ?, ?, NULL, NULL, NULL, NULL, 'seed', 'info', '{}', '{}')
      `);
      database.transaction(() => {
        for (let index = 0; index < 1_001; index += 1) {
          insert.run(
            'diagnostic.seed',
            '2026-11-27T05:40:00.000Z',
            `seed-${index}`,
          );
        }
      })();

      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      const baseUrl = address.replace(/\/$/, '');
      const cookie = await login(baseUrl);
      const response = await fetch(`${baseUrl}/api/v1/events/stream`, {
        headers: { cookie, 'last-event-id': '1' },
        signal: controller.signal,
      });
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();

      const decoder = new TextDecoder();
      let buffer = '';
      while (!buffer.includes(': heartbeat')) {
        const chunk = await reader?.read();
        if (chunk?.done) {
          break;
        }
        buffer += decoder.decode(chunk?.value, { stream: true });
      }

      const ids = [...buffer.matchAll(/^id: (\d+)$/gm)].map((match) =>
        Number(match[1]),
      );
      expect(ids).toHaveLength(1_001);
      expect(ids.at(0)).toBe(2);
      expect(ids.at(-1)).toBe(1_002);
    } finally {
      clearTimeout(timeout);
      controller.abort();
      await app.close();
      eventStore.close();
    }
  }, 20_000);
});
