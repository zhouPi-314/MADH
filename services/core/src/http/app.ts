import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';

import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';

import { SessionManager } from '../auth/session.js';
import {
  createAgentRegistryStore,
  type AgentRegistryStore,
} from '../agents/registry.js';
import {
  createEnvironmentRegistryStore,
  type EnvironmentRegistryStore,
} from '../environment/registry.js';
import {
  createCancellationCoordinator,
  type CancellationCoordinator,
} from '../collaboration/cancellation.js';
import {
  createTaskRegistryStore,
  type TaskRegistryStore,
} from '../tasks/registry.js';
import {
  createDurableBudgetRuntime,
  type BudgetRuntime,
} from '../budget/runtime.js';
import {
  createResourceHistoryStore,
  type ResourceHistoryStore,
} from '../resources/history.js';
import {
  createSecureCredentialStore,
  type SecureCredentialStore,
} from '../security/credentials.js';
import {
  createExecutionStore,
  type ExecutionStore,
} from '../execution/store.js';
import type { ExecutionRuntime } from '../execution/runtime.js';
import type { ExecutionEvidenceSigner } from '../execution/evidence.js';
import {
  createDecisionStore,
  type DecisionStore,
} from '../decisions/store.js';
import {
  createPluginManager,
  type PluginManager,
} from '../plugins/manager.js';
import { createBuiltinPluginCatalog } from '../plugins/builtin.js';
import {
  createBackupService,
  type BackupService,
} from '../backup/service.js';
import {
  openDatabase,
  type DatabaseHandle,
} from '../persistence/database.js';
import {
  createEventStore,
  type EventStore,
} from '../persistence/event-store.js';
import { recoverInterruptedExecutions } from '../execution/recovery.js';
import {
  createEventBroker,
  type EventBroker,
} from './event-stream.js';
import { registerRoutes } from './routes.js';
import {
  isLoopbackHost,
  reject,
  SECURITY_HEADERS,
} from './security.js';

export interface ServiceConfig {
  host: '127.0.0.1';
  port: number;
  dataDirectory: string;
  uiDirectory: string;
  bootstrapToken: string;
  parentPid: number | null;
  agentDescriptorsPath?: string;
  environmentDescriptorsPath?: string;
}

export interface AppDependencies {
  database?: DatabaseHandle;
  eventStore?: EventStore;
  eventBroker?: EventBroker;
  agentRegistry?: AgentRegistryStore;
  environmentRegistry?: EnvironmentRegistryStore;
  taskRegistry?: TaskRegistryStore;
  cancellationCoordinator?: CancellationCoordinator;
  budgetRuntime?: BudgetRuntime;
  resourceHistory?: ResourceHistoryStore;
  secureCredentialStore?: SecureCredentialStore;
  executionStore?: ExecutionStore;
  executionRuntime?: ExecutionRuntime;
  executionEvidenceSigner?: ExecutionEvidenceSigner;
  decisionStore?: DecisionStore;
  pluginManager?: PluginManager;
  backupService?: BackupService;
  sseHeartbeatIntervalMs?: number;
  requestShutdown?: () => void;
}

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function handleError(
  error: Error & { code?: string; statusCode?: number },
  _request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
    return reply.status(400).send(errorBody('invalid_json', 'Malformed JSON body'));
  }

  if (error instanceof ZodError) {
    return reply
      .status(400)
      .send(errorBody('invalid_request', 'Request validation failed'));
  }

  const statusCode = error.statusCode ?? 500;
  const code = statusCode >= 500 ? 'internal_error' : 'request_error';
  return reply.status(statusCode).send(errorBody(code, error.message));
}

export async function buildApp(
  config: ServiceConfig,
  dependencies: AppDependencies = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 64 * 1024,
  });

  const database = dependencies.database ?? openDatabase(config.dataDirectory);
  const eventStore = dependencies.eventStore ?? createEventStore(database);
  const eventBroker = dependencies.eventBroker ?? createEventBroker();
  const agentRegistry =
    dependencies.agentRegistry ?? createAgentRegistryStore(database);
  const environmentRegistry =
    dependencies.environmentRegistry ??
    createEnvironmentRegistryStore(database);
  const taskRegistry =
    dependencies.taskRegistry ?? createTaskRegistryStore(database);
  const cancellationCoordinator =
    dependencies.cancellationCoordinator ?? createCancellationCoordinator();
  const budgetRuntime =
    dependencies.budgetRuntime ?? createDurableBudgetRuntime(database);
  const resourceHistory =
    dependencies.resourceHistory ?? createResourceHistoryStore(database);
  const secureCredentialStore =
    dependencies.secureCredentialStore ?? createSecureCredentialStore(database);
  const executionStore =
    dependencies.executionStore ?? createExecutionStore(database);
  const decisionStore =
    dependencies.decisionStore ?? createDecisionStore(database);
  const pluginManager =
    dependencies.pluginManager ??
    createPluginManager({
      database,
      pluginRoot: path.join(config.dataDirectory, 'plugins'),
      catalog: createBuiltinPluginCatalog(),
      budgetRuntime,
      appendEvent(event) {
        const envelope = eventStore.append({
          eventType: event.eventType,
          schemaVersion: '1.0',
          timestamp: new Date().toISOString(),
          correlationId: randomUUID(),
          causationId: null,
          taskId: null,
          agentInstanceId: null,
          roleId: null,
          source: 'plugin-runtime',
          severity: event.severity,
          payload: event.payload,
          traceContext: {},
        });
        eventBroker.publish(envelope);
      },
    });
  const backupService =
    dependencies.backupService ??
    createBackupService({
      database,
      dataDirectory: config.dataDirectory,
    });
  const ownsResources =
    !dependencies.database &&
    !dependencies.eventStore &&
    !dependencies.eventBroker;
  const sessions = new SessionManager(config.bootstrapToken);
  const startedAt = Date.now();

  app.addHook('onRequest', async (request, reply) => {
    if (!isLoopbackHost(request.headers.host)) {
      return reject(reply, 403, 'host_rejected', 'Host is not loopback');
    }
  });

  app.addHook('onSend', async (_request, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      reply.header(name, value);
    }
  });

  app.setErrorHandler(handleError);
  app.setNotFoundHandler((_request, reply) => {
    return reply
      .status(404)
      .send(errorBody('not_found', 'Route was not found'));
  });

  registerRoutes(app, {
    database,
    eventStore,
    eventBroker,
    agentRegistry,
    environmentRegistry,
    taskRegistry,
    cancellationCoordinator,
    budgetRuntime,
    resourceHistory,
    secureCredentialStore,
    executionStore,
    decisionStore,
    pluginManager,
    backupService,
    ...(dependencies.executionRuntime
      ? { executionRuntime: dependencies.executionRuntime }
      : {}),
    ...(dependencies.executionEvidenceSigner
      ? {
          executionEvidenceSigner:
            dependencies.executionEvidenceSigner,
        }
      : {}),
    agentDescriptorsPath:
      config.agentDescriptorsPath ??
      path.join(config.dataDirectory, 'config', 'agent-descriptors.json'),
    environmentDescriptorsPath:
      config.environmentDescriptorsPath ??
      path.join(
        config.dataDirectory,
        'config',
        'environment-probes.json',
      ),
    sseHeartbeatIntervalMs: dependencies.sseHeartbeatIntervalMs ?? 15_000,
    sessions,
    uiDirectory: config.uiDirectory,
    version: '0.1.0',
    startedAt,
    requestShutdown: dependencies.requestShutdown ?? (() => undefined),
  });

  const assetsDirectory = path.join(config.uiDirectory, 'assets');
  if (existsSync(assetsDirectory)) {
    await app.register(fastifyStatic, {
      root: assetsDirectory,
      prefix: '/assets/',
      decorateReply: false,
    });
  }

  app.addHook('onClose', async () => {
    await cancellationCoordinator.cancelAll(
      'MADH service shutdown',
      1_500,
    );
    if (ownsResources) {
      eventStore.close();
      eventBroker.close();
    }
  });

  const startedEvent = eventStore.append({
    eventType: 'service.started',
    schemaVersion: '1.0',
    timestamp: new Date().toISOString(),
    correlationId: randomUUID(),
    causationId: null,
    taskId: null,
    agentInstanceId: null,
    roleId: null,
    source: 'madh-core',
    severity: 'info',
    payload: {
      host: config.host,
      port: config.port,
    },
    traceContext: {},
  });
  eventBroker.publish(startedEvent);

  recoverInterruptedExecutions({
    taskRegistry,
    executionStore,
    appendEvent(event) {
      const envelope = eventStore.append({
        eventType: event.eventType,
        schemaVersion: '1.0',
        timestamp: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: null,
        taskId: event.taskId,
        agentInstanceId: event.agentInstanceId,
        roleId: null,
        source: 'madh-core',
        severity: event.severity,
        payload: event.payload,
        traceContext: {},
      });
      eventBroker.publish(envelope);
    },
  });

  return app;
}
