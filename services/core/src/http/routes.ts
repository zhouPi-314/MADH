import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  DiagnosticPingRequestSchema,
  CollaborationSnapshotSchema,
  BudgetPolicySchema,
  BudgetRequestSchema,
  BudgetUsageSchema,
  CredentialKeysSchema,
  CredentialSetRequestSchema,
  EnvironmentSnapshotSchema,
  ExecutionStartRequestSchema,
  DecisionOverrideRequestSchema,
  DecisionRecordSchema,
  DecisionRequestSchema,
  PluginInvokeRequestSchema,
  PluginManifestSchema,
  PluginPermissionRequestSchema,
  HealthResponseSchema,
  HandoffRequestSchema,
  InterventionRequestSchema,
  InterventionResultSchema,
  ProjectCreateRequestSchema,
  ProjectRecordSchema,
  ProjectSnapshotSchema,
  RoleBindingSchema,
  RoleRecordSchema,
  TaskAssignmentOverrideRequestSchema,
  TaskCreateRequestSchema,
  TaskDependencyReplaceRequestSchema,
  TaskDependencySchema,
  TaskPatchRequestSchema,
  TaskRecordSchema,
  TaskTransitionRequestSchema,
  UserMessageRequestSchema,
  type ProjectRecord,
} from '@madh/contracts';
import type {
  FastifyInstance,
  preHandlerAsyncHookHandler,
} from 'fastify';

import type { SessionManager } from '../auth/session.js';
import type { DatabaseHandle } from '../persistence/database.js';
import type { EventStore } from '../persistence/event-store.js';
import type { AgentRegistryStore } from '../agents/registry.js';
import type { EnvironmentRegistryStore } from '../environment/registry.js';
import { loadEnvironmentProbes } from '../environment/descriptors.js';
import { discoverEnvironment } from '../environment/discovery.js';
import {
  TaskRevisionConflictError,
  type TaskRegistryStore,
} from '../tasks/registry.js';
import type { CancellationCoordinator } from '../collaboration/cancellation.js';
import { buildCollaborationSnapshot } from '../collaboration/snapshot.js';
import {
  BudgetError,
} from '../budget/controller.js';
import type { BudgetRuntime } from '../budget/runtime.js';
import { snapshotCurrentResourcesWithGpu } from '../resources/provider.js';
import type { ResourceHistoryStore } from '../resources/history.js';
import type { SecureCredentialStore } from '../security/credentials.js';
import type { ExecutionStore } from '../execution/store.js';
import {
  ExecutionRuntimeError,
  createExecutionRuntime,
  type ExecutionRuntime,
} from '../execution/runtime.js';
import {
  ensureExecutionEvidenceSigner,
  type ExecutionEvidenceSigner,
} from '../execution/evidence.js';
import { createProcessAgentExecutor } from '../execution/adapters.js';
import { createDesktopUiExecutor } from '../execution/desktop-ui.js';
import { authorizeTaskExecution } from '../agents/authorization.js';
import {
  inspectWorkspaceRoot,
  WorkspaceBoundaryError,
} from '../tasks/workspace.js';
import type { DecisionStore } from '../decisions/store.js';
import {
  DecisionStrategyError,
  evaluateDecision,
} from '../decisions/strategies.js';
import {
  PluginManagerError,
  type PluginManager,
} from '../plugins/manager.js';
import type { BackupService } from '../backup/service.js';
import {
  calculateWeightedProgress,
  DependencyGraphError,
  parentHierarchyCycle,
  readyTaskIds,
} from '../tasks/graph.js';
import { scheduleReadyTasks } from '../tasks/scheduler.js';
import { validateTaskTransition } from '../tasks/state-machine.js';
import { loadAgentDescriptors } from '../agents/descriptors.js';
import { discoverAgent } from '../agents/discovery.js';
import {
  openEventStream,
  type EventBroker,
} from './event-stream.js';
import {
  assertSameOriginMutation,
  isLoopbackHost,
  reject,
} from './security.js';

export interface RouteDependencies {
  database: DatabaseHandle;
  eventStore: EventStore;
  eventBroker: EventBroker;
  agentRegistry: AgentRegistryStore;
  environmentRegistry: EnvironmentRegistryStore;
  taskRegistry: TaskRegistryStore;
  cancellationCoordinator: CancellationCoordinator;
  budgetRuntime: BudgetRuntime;
  resourceHistory: ResourceHistoryStore;
  secureCredentialStore: SecureCredentialStore;
  executionStore: ExecutionStore;
  executionRuntime?: ExecutionRuntime;
  executionEvidenceSigner?: ExecutionEvidenceSigner;
  decisionStore: DecisionStore;
  pluginManager: PluginManager;
  backupService: BackupService;
  agentDescriptorsPath: string;
  environmentDescriptorsPath: string;
  sseHeartbeatIntervalMs: number;
  sessions: SessionManager;
  uiDirectory: string;
  version: string;
  startedAt: number;
  requestShutdown: () => void;
}

function readJournalMode(database: DatabaseHandle): 'wal' {
  const row = database.prepare('PRAGMA journal_mode').get() as {
    journal_mode: string;
  };
  if (row.journal_mode.toLowerCase() !== 'wal') {
    throw new Error('SQLite is not running in WAL mode');
  }
  return 'wal';
}

function readSqliteVersion(database: DatabaseHandle): string {
  const row = database
    .prepare('SELECT sqlite_version() AS version')
    .get() as { version: string };
  return row.version;
}

export function registerRoutes(
  app: FastifyInstance,
  dependencies: RouteDependencies,
): void {
  const {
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
    executionRuntime: injectedExecutionRuntime,
    executionEvidenceSigner: injectedExecutionEvidenceSigner,
    decisionStore,
    pluginManager,
    backupService,
    agentDescriptorsPath,
    environmentDescriptorsPath,
    sseHeartbeatIntervalMs,
    sessions,
    uiDirectory,
    version,
    startedAt,
    requestShutdown,
  } = dependencies;

  const publishTaskEvent = (
    eventType: string,
    payload: Record<string, unknown>,
    taskId: string | null = null,
  ) => {
    const event = eventStore.append({
      eventType,
      schemaVersion: '1.0',
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      causationId: null,
      taskId,
      agentInstanceId: null,
      roleId: null,
      source: 'task-planner',
      severity: 'info',
      payload,
      traceContext: {},
    });
    eventBroker.publish(event);
  };

  const publishExecutionEvent = (event: {
    eventType: string;
    payload: Record<string, unknown>;
    taskId: string | null;
    agentInstanceId: string | null;
    severity: 'info' | 'warning' | 'error';
  }) => {
    const envelope = eventStore.append({
      eventType: event.eventType,
      schemaVersion: '1.0',
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      causationId: null,
      taskId: event.taskId,
      agentInstanceId: event.agentInstanceId,
      roleId: null,
      source: 'agent-executor',
      severity: event.severity,
      payload: event.payload,
      traceContext: {},
    });
    eventBroker.publish(envelope);
  };

  const publishDecisionEvent = (
    eventType: string,
    payload: Record<string, unknown>,
    taskId: string | null,
  ) => {
    const envelope = eventStore.append({
      eventType,
      schemaVersion: '1.0',
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      causationId: null,
      taskId,
      agentInstanceId: null,
      roleId: null,
      source: 'decision-engine',
      severity: 'info',
      payload,
      traceContext: {},
    });
    eventBroker.publish(envelope);
  };

  const publishBackupEvent = (
    eventType: string,
    payload: Record<string, unknown>,
    severity: 'info' | 'warning' | 'error' = 'info',
  ) => {
    const envelope = eventStore.append({
      eventType,
      schemaVersion: '1.0',
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      causationId: null,
      taskId: null,
      agentInstanceId: null,
      roleId: null,
      source: 'backup-service',
      severity,
      payload,
      traceContext: {},
    });
    eventBroker.publish(envelope);
  };

  let executionRuntime = injectedExecutionRuntime ?? null;
  let executionEvidenceSigner = injectedExecutionEvidenceSigner ?? null;

  const getExecutionEvidenceSigner =
    async (): Promise<ExecutionEvidenceSigner> => {
      executionEvidenceSigner ??=
        await ensureExecutionEvidenceSigner(secureCredentialStore);
      return executionEvidenceSigner;
    };

  const getExecutionRuntime = async (): Promise<ExecutionRuntime> => {
    if (executionRuntime) {
      return executionRuntime;
    }
    executionRuntime = createExecutionRuntime({
      agentRegistry,
      taskRegistry,
      budgetRuntime,
      cancellationCoordinator,
      executionStore,
      signer: await getExecutionEvidenceSigner(),
      authorize: (task, agentId) =>
        authorizeTaskExecution(
          task,
          agentId,
          agentRegistry.listRoles(),
          agentRegistry.listRoleBindings(),
        ),
      appendEvent: publishExecutionEvent,
    });
    return executionRuntime;
  };

  const configureDescriptorExecutor = async (
    runtime: ExecutionRuntime,
    agentId: string,
  ): Promise<void> => {
    const descriptors = await loadAgentDescriptors(agentDescriptorsPath);
    const descriptor = descriptors.find((item) => item.id === agentId);
    if (descriptor?.desktopUiProfile) {
      runtime.register(
        createDesktopUiExecutor({
          profile: descriptor.desktopUiProfile,
        }),
      );
      return;
    }
    if (
      !descriptor?.execution ||
      !descriptor.executablePath ||
      descriptor.kind !== 'cli'
    ) {
      return;
    }
    runtime.register(
      createProcessAgentExecutor({
        agentId: descriptor.id,
        adapterId: descriptor.adapterId,
        executablePath: descriptor.executablePath,
        args: descriptor.execution.args,
        ...(descriptor.execution.environment === undefined
          ? {}
          : { environment: descriptor.execution.environment }),
        ...(descriptor.execution.nativeSandboxStrategy === undefined
          ? {}
          : {
              nativeSandboxStrategy:
                descriptor.execution.nativeSandboxStrategy,
            }),
        credentialEnvironment:
          descriptor.execution.credentialEnvironment,
        credentials: secureCredentialStore,
        sandboxRunnerPath:
          process.env.MADH_SANDBOX_RUNNER ??
          path.resolve(
            process.cwd(),
            'artifacts',
            'sandbox',
            'MadhSandboxRunner.exe',
          ),
        ...(descriptor.execution.readOnlyPaths === undefined
          ? {}
          : {
              sandboxReadOnlyPaths:
                descriptor.execution.readOnlyPaths,
            }),
        ...(descriptor.execution.readWritePaths === undefined
          ? {}
          : {
              sandboxReadWritePaths:
                descriptor.execution.readWritePaths,
            }),
        ...(descriptor.execution.timeoutMs === undefined
          ? {}
          : { timeoutMs: descriptor.execution.timeoutMs }),
        ...(descriptor.execution.cwd === undefined
          ? {}
          : { cwd: descriptor.execution.cwd }),
      }),
    );
  };

  const requireSession: preHandlerAsyncHookHandler = async (
    request,
    reply,
  ) => {
    if (!isLoopbackHost(request.headers.host)) {
      return reject(reply, 403, 'host_rejected', 'Host is not loopback');
    }

    if (!sessions.hasValidSession(request.headers.cookie)) {
      return reject(reply, 401, 'unauthorized', 'A valid local session is required');
    }
  };

  app.get('/api/v1/health', async () => {
    return HealthResponseSchema.parse({
      status: 'ok',
      service: 'madh-core',
      schemaVersion: '1.0',
      version,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1_000),
      database: {
        journalMode: readJournalMode(database),
        sqliteVersion: readSqliteVersion(database),
      },
      eventCount: eventStore.latestId(),
    });
  });

  app.get('/api/v1/status', { preHandler: requireSession }, async () => {
    return {
      service: 'madh-core',
      schemaVersion: '1.0',
      version,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1_000),
      eventCount: eventStore.latestId(),
      database: {
        journalMode: readJournalMode(database),
        sqliteVersion: readSqliteVersion(database),
      },
    };
  });

  app.get('/api/v1/agents', { preHandler: requireSession }, async () => ({
    agents: agentRegistry.list(),
  }));

  app.get(
    '/api/v1/credentials',
    { preHandler: requireSession },
    async () => CredentialKeysSchema.parse({
      keys: secureCredentialStore.listKeys(),
    }),
  );

  app.put<{ Params: { key: string } }>(
    '/api/v1/credentials/:key',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      if (request.params.key.startsWith('madh.internal.')) {
        return reject(
          reply,
          403,
          'reserved_credential_key',
          'Internal credential keys cannot be modified through the API',
        );
      }
      const input = CredentialSetRequestSchema.parse(request.body);
      await secureCredentialStore.set(request.params.key, input.value);
      publishTaskEvent('credential.stored', {
        key: request.params.key,
      });
      return reply.status(204).send();
    },
  );

  app.delete<{ Params: { key: string } }>(
    '/api/v1/credentials/:key',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      if (request.params.key.startsWith('madh.internal.')) {
        return reject(
          reply,
          403,
          'reserved_credential_key',
          'Internal credential keys cannot be modified through the API',
        );
      }
      secureCredentialStore.delete(request.params.key);
      publishTaskEvent('credential.deleted', {
        key: request.params.key,
      });
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { agentId: string } }>(
    '/api/v1/agents/:agentId',
    { preHandler: requireSession },
    async (request, reply) => {
      const agent = agentRegistry.get(request.params.agentId);
      return agent
        ? agent
        : reject(reply, 404, 'agent_not_found', 'Agent was not found');
    },
  );

  app.post(
    '/api/v1/agents/discover',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }

      let descriptors;
      try {
        descriptors = await loadAgentDescriptors(agentDescriptorsPath);
      } catch (error) {
        return reject(
          reply,
          400,
          'agent_descriptors_invalid',
          error instanceof Error
            ? error.message
            : 'Agent descriptors could not be loaded',
        );
      }

      const agents = [];
      for (const descriptor of descriptors) {
        const discovered = await discoverAgent(descriptor);
        const stored = agentRegistry.upsert(discovered);
        agents.push(stored);
        const event = eventStore.append({
          eventType: 'agent.discovered',
          schemaVersion: '1.0',
          timestamp: new Date().toISOString(),
          correlationId: randomUUID(),
          causationId: null,
          taskId: null,
          agentInstanceId: stored.id,
          roleId: null,
          source: 'environment-probe',
          severity: 'info',
          payload: {
            verificationLevel: stored.verificationLevel,
            health: stored.health,
            authStatus: stored.authStatus,
          },
          traceContext: {},
        });
        eventBroker.publish(event);
      }

      return { agents };
    },
  );

  app.get('/api/v1/roles', { preHandler: requireSession }, async () => ({
    roles: agentRegistry.listRoles(),
  }));

  const environmentSnapshot = () =>
    EnvironmentSnapshotSchema.parse({
      schemaVersion: '1.0',
      lastDetectedAt: environmentRegistry.lastDetectedAt(),
      tools: environmentRegistry.list(),
      capabilities: environmentRegistry.capabilities(),
    });

  app.get(
    '/api/v1/environment',
    { preHandler: requireSession },
    async () => environmentSnapshot(),
  );

  app.get(
    '/api/v1/environment/capabilities',
    { preHandler: requireSession },
    async () => ({
      capabilities: environmentRegistry.capabilities(),
    }),
  );

  app.get(
    '/api/v1/environment/report',
    { preHandler: requireSession },
    async (_request, reply) => {
      return reply
        .header(
          'content-disposition',
          'attachment; filename="madh-environment-report.json"',
        )
        .type('application/json; charset=utf-8')
        .send(environmentSnapshot());
    },
  );

  app.post(
    '/api/v1/environment/discover',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }

      let descriptors;
      try {
        descriptors = await loadEnvironmentProbes(
          environmentDescriptorsPath,
        );
      } catch (error) {
        return reject(
          reply,
          400,
          'environment_descriptors_invalid',
          error instanceof Error
            ? error.message
            : 'Environment descriptors could not be loaded',
        );
      }

      const tools = await discoverEnvironment(descriptors);
      const snapshot = environmentRegistry.replace(tools);
      const event = eventStore.append({
        eventType: 'environment.discovered',
        schemaVersion: '1.0',
        timestamp: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: null,
        taskId: null,
        agentInstanceId: null,
        roleId: null,
        source: 'environment-probe',
        severity: 'info',
        payload: {
          tools: snapshot.tools.length,
          ready: snapshot.tools.filter((tool) => tool.state === 'ready').length,
          degraded: snapshot.tools.filter((tool) => tool.state === 'degraded')
            .length,
          missing: snapshot.tools.filter((tool) => tool.state === 'missing')
            .length,
        },
        traceContext: {},
      });
      eventBroker.publish(event);
      return snapshot;
    },
  );

  const buildProjectSnapshot = (project: ProjectRecord) => {
    const tasks = taskRegistry.listTasks(project.id);
    const dependencies = taskRegistry.listDependencies(project.id);
    const completed = new Set(
      tasks
        .filter((task) => task.status === 'completed')
        .map((task) => task.id),
    );
    const ready = new Set(
      readyTaskIds(tasks, dependencies, completed),
    );
    const environment = EnvironmentSnapshotSchema.parse({
      schemaVersion: '1.0',
      lastDetectedAt: environmentRegistry.lastDetectedAt(),
      tools: environmentRegistry.list(),
      capabilities: environmentRegistry.capabilities(),
    });

    return ProjectSnapshotSchema.parse({
      project,
      tasks,
      dependencies,
      progress: calculateWeightedProgress(tasks),
      scheduledTasks: scheduleReadyTasks(
        tasks,
        dependencies,
        agentRegistry.list(),
        environment,
      ),
      invalidDependencies: tasks
        .filter(
          (task) => task.status === 'ready' && !ready.has(task.id),
        )
        .map((task) => task.id),
      generatedAt: new Date().toISOString(),
    });
  };

  app.get(
    '/api/v1/projects',
    { preHandler: requireSession },
    async () => ({ projects: taskRegistry.listProjects() }),
  );

  app.get(
    '/api/v1/budget',
    { preHandler: requireSession },
    async () => {
      const resources = await snapshotCurrentResourcesWithGpu();
      resourceHistory.record(resources);
      return {
        summary: budgetRuntime.summary(),
        resources,
        resourceHistoryCount: resourceHistory.count(),
      };
    },
  );

  app.post(
    '/api/v1/budget/policy',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const policy = BudgetPolicySchema.parse(request.body);
      budgetRuntime.replacePolicy(policy);
      publishTaskEvent('budget.policy_updated', {
        mode: policy.mode,
        totalTokens: policy.totalTokens,
        maxCalls: policy.maxCalls,
        maxConcurrency: policy.maxConcurrency,
      });
      return { summary: budgetRuntime.summary() };
    },
  );

  app.post(
    '/api/v1/budget/reservations',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        const input = BudgetRequestSchema.parse(request.body);
        const reservation = budgetRuntime.reserve(input);
        publishTaskEvent('budget.reserved', {
          reservationId: reservation.id,
          estimatedTokens: reservation.estimatedTokens,
        });
        return reply.status(201).send(reservation);
      } catch (error) {
        if (error instanceof BudgetError) {
          publishTaskEvent('budget.rejected', {
            code: error.code,
            message: error.message,
          });
          return reject(reply, 409, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { reservationId: string } }>(
    '/api/v1/budget/reservations/:reservationId/authorize',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        const reservation = budgetRuntime.authorize(
          request.params.reservationId,
        );
        publishTaskEvent('budget.authorized', {
          reservationId: reservation.id,
        });
        return reservation;
      } catch (error) {
        if (error instanceof BudgetError) {
          return reject(reply, 409, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { reservationId: string } }>(
    '/api/v1/budget/reservations/:reservationId/settle',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        const usage = BudgetUsageSchema.parse(request.body);
        const reservation = budgetRuntime.settle(
          request.params.reservationId,
          usage,
        );
        publishTaskEvent('budget.settled', {
          reservationId: reservation.id,
          trust: usage.trust,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costUsd: usage.costUsd,
        });
        return reservation;
      } catch (error) {
        if (error instanceof BudgetError) {
          return reject(reply, 409, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { reservationId: string } }>(
    '/api/v1/budget/reservations/:reservationId/release',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        const reservation = budgetRuntime.release(
          request.params.reservationId,
        );
        publishTaskEvent('budget.released', {
          reservationId: reservation.id,
        });
        return reservation;
      } catch (error) {
        if (error instanceof BudgetError) {
          return reject(reply, 409, error.code, error.message);
        }
        throw error;
      }
    },
  );

  const pluginErrorStatus = (error: PluginManagerError): number =>
    error.code === 'plugin_not_found' ||
    error.code === 'plugin_not_installed'
      ? 404
      : error.code === 'plugin_permission_invalid'
        ? 400
        : 409;

  app.get(
    '/api/v1/plugins',
    { preHandler: requireSession },
    async () => ({
      plugins: pluginManager.listInstalled(),
    }),
  );

  app.get(
    '/api/v1/plugins/catalog',
    { preHandler: requireSession },
    async () => ({
      plugins: pluginManager.listCatalog(),
    }),
  );

  app.post(
    '/api/v1/plugins/import',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const manifest = PluginManifestSchema.parse(request.body);
      try {
        return reply
          .status(201)
          .send(await pluginManager.importManifest(manifest));
      } catch (error) {
        if (error instanceof PluginManagerError) {
          return reject(
            reply,
            pluginErrorStatus(error),
            error.code,
            error.message,
          );
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { pluginId: string } }>(
    '/api/v1/plugins/:pluginId/install',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        return reply
          .status(201)
          .send(await pluginManager.install(request.params.pluginId));
      } catch (error) {
        if (error instanceof PluginManagerError) {
          return reject(
            reply,
            pluginErrorStatus(error),
            error.code,
            error.message,
          );
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { pluginId: string } }>(
    '/api/v1/plugins/:pluginId/permissions',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const input = PluginPermissionRequestSchema.parse(request.body);
      try {
        return pluginManager.grantPermissions(
          request.params.pluginId,
          input.permissions,
        );
      } catch (error) {
        if (error instanceof PluginManagerError) {
          return reject(
            reply,
            pluginErrorStatus(error),
            error.code,
            error.message,
          );
        }
        throw error;
      }
    },
  );

  for (const action of ['enable', 'disable'] as const) {
    app.post<{ Params: { pluginId: string } }>(
      `/api/v1/plugins/:pluginId/${action}`,
      { preHandler: requireSession },
      async (request, reply) => {
        if (!assertSameOriginMutation(request, reply)) {
          return;
        }
        try {
          return action === 'enable'
            ? pluginManager.enable(request.params.pluginId)
            : pluginManager.disable(request.params.pluginId);
        } catch (error) {
          if (error instanceof PluginManagerError) {
            return reject(
              reply,
              pluginErrorStatus(error),
              error.code,
              error.message,
            );
          }
          throw error;
        }
      },
    );
  }

  app.post<{ Params: { pluginId: string } }>(
    '/api/v1/plugins/:pluginId/update',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        return await pluginManager.update(request.params.pluginId);
      } catch (error) {
        if (error instanceof PluginManagerError) {
          return reject(
            reply,
            pluginErrorStatus(error),
            error.code,
            error.message,
          );
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: { pluginId: string } }>(
    '/api/v1/plugins/:pluginId',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        await pluginManager.uninstall(request.params.pluginId);
        return reply.status(204).send();
      } catch (error) {
        if (error instanceof PluginManagerError) {
          return reject(
            reply,
            pluginErrorStatus(error),
            error.code,
            error.message,
          );
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { pluginId: string } }>(
    '/api/v1/plugins/:pluginId/invoke',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const input = PluginInvokeRequestSchema.parse(request.body);
      try {
        return await pluginManager.invoke(request.params.pluginId, input);
      } catch (error) {
        if (error instanceof PluginManagerError) {
          return reject(
            reply,
            pluginErrorStatus(error),
            error.code,
            error.message,
          );
        }
        if (error instanceof BudgetError) {
          return reject(reply, 409, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.get(
    '/api/v1/backups',
    { preHandler: requireSession },
    async () => ({ backups: backupService.list() }),
  );

  app.post(
    '/api/v1/backups',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        const manifest = await backupService.create();
        publishBackupEvent('backup.created', {
          backupId: manifest.id,
          databaseBytes: manifest.databaseBytes,
          databaseDigest: manifest.databaseDigest,
          pluginDataIncluded: manifest.pluginDataIncluded,
        });
        return reply.status(201).send(manifest);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Backup creation failed';
        publishBackupEvent(
          'backup.failed',
          { message },
          'error',
        );
        return reject(reply, 500, 'backup_failed', message);
      }
    },
  );

  app.get<{ Params: { backupId: string } }>(
    '/api/v1/backups/:backupId/verify',
    { preHandler: requireSession },
    async (request, reply) => {
      try {
        return {
          manifest: await backupService.verify(request.params.backupId),
          verified: true,
        };
      } catch (error) {
        return reject(
          reply,
          409,
          'backup_invalid',
          error instanceof Error ? error.message : 'Backup verification failed',
        );
      }
    },
  );

  app.post<{ Params: { backupId: string } }>(
    '/api/v1/backups/:backupId/restore',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      try {
        const result = await backupService.requestRestore(
          request.params.backupId,
        );
        publishBackupEvent('backup.restore_requested', {
          backupId: result.backupId,
          requiresRestart: true,
        }, 'warning');
        return reply.status(202).send(result);
      } catch (error) {
        return reject(
          reply,
          409,
          'backup_restore_rejected',
          error instanceof Error
            ? error.message
            : 'Backup restore request failed',
        );
      }
    },
  );

  app.get<{
    Querystring: { projectId?: string; limit?: string };
  }>(
    '/api/v1/decisions',
    { preHandler: requireSession },
    async (request, reply) => {
      const limit = Number(request.query.limit ?? 100);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        return reject(
          reply,
          400,
          'invalid_query',
          'limit must be between 1 and 500',
        );
      }
      return {
        decisions: decisionStore.list(request.query.projectId, limit),
      };
    },
  );

  app.post(
    '/api/v1/decisions',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const input = DecisionRequestSchema.parse(request.body);
      if (
        input.projectId &&
        !taskRegistry.getProject(input.projectId)
      ) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Decision project was not found',
        );
      }
      if (
        input.projectId &&
        input.taskId &&
        !taskRegistry.getTask(input.projectId, input.taskId)
      ) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Decision task was not found',
        );
      }

      try {
        const evaluation = evaluateDecision(input);
        const createdAt = new Date().toISOString();
        const record = DecisionRecordSchema.parse({
          id: `decision.${randomUUID()}`,
          ...input,
          strategyUsed: evaluation.strategyUsed,
          strategyVersion: evaluation.strategyVersion,
          rounds: evaluation.rounds,
          result: {
            selectedCandidateId: evaluation.selectedCandidateId,
            score: evaluation.score,
            confidence: evaluation.confidence,
            rationale: evaluation.rationale,
            dissent: evaluation.dissent,
            degradedToBaseline: evaluation.degradedToBaseline,
            modelStatus: evaluation.modelStatus,
            metrics: evaluation.metrics,
          },
          status: 'active',
          override: null,
          createdAt,
        });
        decisionStore.save(record);
        publishDecisionEvent(
          'decision.created',
          {
            projectId: record.projectId,
            decisionId: record.id,
            strategy: record.strategy,
            strategyUsed: record.strategyUsed,
            selectedCandidateId:
              record.result.selectedCandidateId,
            degradedToBaseline:
              record.result.degradedToBaseline,
          },
          record.taskId,
        );
        return reply.status(201).send(record);
      } catch (error) {
        if (error instanceof DecisionStrategyError) {
          return reject(
            reply,
            409,
            error.code,
            error.message,
          );
        }
        throw error;
      }
    },
  );

  app.get<{ Params: { decisionId: string } }>(
    '/api/v1/decisions/:decisionId',
    { preHandler: requireSession },
    async (request, reply) => {
      const decision = decisionStore.get(request.params.decisionId);
      return decision
        ? decision
        : reject(
            reply,
            404,
            'decision_not_found',
            'Decision was not found',
          );
    },
  );

  app.post<{ Params: { decisionId: string } }>(
    '/api/v1/decisions/:decisionId/override',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const current = decisionStore.get(request.params.decisionId);
      if (!current) {
        return reject(
          reply,
          404,
          'decision_not_found',
          'Decision was not found',
        );
      }
      if (current.status !== 'active') {
        return reject(
          reply,
          409,
          'decision_override_conflict',
          'Decision was already overridden',
        );
      }
      const input = DecisionOverrideRequestSchema.parse(request.body);
      if (
        input.selectedCandidateId !== null &&
        !current.candidates.some(
          (candidate) => candidate.id === input.selectedCandidateId,
        )
      ) {
        return reject(
          reply,
          400,
          'invalid_override_candidate',
          'Override candidate was not found in the decision',
        );
      }
      const updated = decisionStore.override(current.id, {
        ...input,
        reviewer: 'local-user',
        createdAt: new Date().toISOString(),
      });
      publishDecisionEvent(
        'decision.overridden',
        {
          projectId: updated.projectId,
          decisionId: updated.id,
          machineSelectedCandidateId:
            updated.result.selectedCandidateId,
          humanSelectedCandidateId:
            updated.override?.selectedCandidateId ?? null,
          reason: updated.override?.reason,
        },
        updated.taskId,
      );
      return updated;
    },
  );

  app.post(
    '/api/v1/projects',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const input = ProjectCreateRequestSchema.parse(request.body);
      let workspaceRoot: string;
      try {
        workspaceRoot = await inspectWorkspaceRoot(input.workspaceRoot);
      } catch (error) {
        if (error instanceof WorkspaceBoundaryError) {
          return reject(
            reply,
            400,
            'invalid_workspace',
            error.message,
          );
        }
        throw error;
      }
      const now = new Date().toISOString();
      const project = ProjectRecordSchema.parse({
        id: `project.${randomUUID()}`,
        name: input.name,
        description: input.description,
        workspaceRoot,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      taskRegistry.upsertProject(project);
      publishTaskEvent('project.created', {
        projectId: project.id,
        name: project.name,
      });
      return reply.status(201).send(project);
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/snapshot',
    { preHandler: requireSession },
    async (request, reply) => {
      const project = taskRegistry.getProject(request.params.projectId);
      return project
        ? buildProjectSnapshot(project)
        : reject(
            reply,
            404,
            'project_not_found',
            'Project was not found',
          );
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/archive',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const project = taskRegistry.getProject(request.params.projectId);
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      const archived = ProjectRecordSchema.parse({
        ...project,
        status: 'archived',
        updatedAt: new Date().toISOString(),
      });
      taskRegistry.upsertProject(archived);
      publishTaskEvent('project.archived', {
        projectId: archived.id,
      });
      return archived;
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/tasks',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const project = taskRegistry.getProject(request.params.projectId);
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      const input = TaskCreateRequestSchema.parse(request.body);
      if (
        input.parentTaskId &&
        !taskRegistry.getTask(project.id, input.parentTaskId)
      ) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Parent task was not found',
        );
      }

      const now = new Date().toISOString();
      const task = TaskRecordSchema.parse({
        id: `task.${randomUUID()}`,
        projectId: project.id,
        parentTaskId: input.parentTaskId,
        title: input.title,
        description: input.description,
        priority: input.priority,
        weight: input.weight,
        estimatedMinutes: input.estimatedMinutes,
        dueAt: input.dueAt,
        requiredCapabilities: input.requiredCapabilities,
        candidateAgentIds: input.candidateAgentIds,
        budgetPolicyId: input.budgetPolicyId,
        permissionScope: input.permissionScope,
        status: 'draft',
        completion: 0,
        assignment: {
          agentId: null,
          source: 'none',
          reason: null,
          assignedAt: null,
        },
        acceptanceGates: input.acceptanceGates,
        reviewStatus: 'pending',
        artifacts: input.artifacts,
        testResults: input.testResults,
        revision: 0,
        createdAt: now,
        updatedAt: now,
      });
      taskRegistry.upsertTask(task);
      publishTaskEvent(
        'task.created',
        {
          projectId: project.id,
          title: task.title,
          priority: task.priority,
          weight: task.weight,
        },
        task.id,
      );
      return reply.status(201).send(task);
    },
  );

  app.patch<{ Params: { projectId: string; taskId: string } }>(
    '/api/v1/projects/:projectId/tasks/:taskId',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const task = taskRegistry.getTask(
        request.params.projectId,
        request.params.taskId,
      );
      if (!task) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      const patch = TaskPatchRequestSchema.parse(request.body);
      const executionReferences =
        patch.acceptanceGates
          ?.filter(
            (gate) =>
              gate.status === 'passed' &&
              gate.evidence?.startsWith('execution:'),
          )
          .map((gate) => gate.evidence?.slice('execution:'.length) ?? '') ??
        [];
      if (executionReferences.length > 0) {
        const signer = await getExecutionEvidenceSigner();
        for (const executionId of executionReferences) {
          const execution = executionStore.get(executionId);
          if (
            !execution ||
            execution.projectId !== task.projectId ||
            execution.taskId !== task.id ||
            execution.status !== 'completed' ||
            execution.evidence === null ||
            !signer.verify(
              execution.evidence.payload,
              execution.evidence.signature,
            )
          ) {
            return reject(
              reply,
              409,
              'execution_evidence_invalid',
              `Execution evidence could not be verified: ${executionId}`,
            );
          }
        }
      }
      if (
        patch.parentTaskId &&
        !taskRegistry.getTask(task.projectId, patch.parentTaskId)
      ) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Parent task was not found',
        );
      }
      if (patch.parentTaskId) {
        const hierarchyCycle = parentHierarchyCycle(
          taskRegistry.listTasks(task.projectId),
          task.id,
          patch.parentTaskId,
        );
        if (hierarchyCycle) {
          return reject(
            reply,
            409,
            'task_hierarchy_cycle',
            `Task hierarchy cycle: ${hierarchyCycle.join(' -> ')}`,
          );
        }
      }
      const { expectedRevision, ...changes } = patch;
      let updated;
      try {
        updated = taskRegistry.updateTask(
          TaskRecordSchema.parse({
            ...task,
            ...changes,
            updatedAt: new Date().toISOString(),
          }),
          expectedRevision,
        );
      } catch (error) {
        if (error instanceof TaskRevisionConflictError) {
          return reject(reply, 409, 'revision_conflict', error.message);
        }
        throw error;
      }
      publishTaskEvent(
        'task.updated',
        {
          projectId: task.projectId,
          fields: Object.keys(patch),
        },
        task.id,
      );
      return updated;
    },
  );

  app.put<{ Params: { projectId: string; taskId: string } }>(
    '/api/v1/projects/:projectId/tasks/:taskId/dependencies',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const project = taskRegistry.getProject(request.params.projectId);
      const task = taskRegistry.getTask(
        request.params.projectId,
        request.params.taskId,
      );
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      if (!task) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      const input = TaskDependencyReplaceRequestSchema.parse(request.body);
      if (
        input.dependsOnTaskIds.some(
          (taskId) => !taskRegistry.getTask(project.id, taskId),
        )
      ) {
        return reject(
          reply,
          404,
          'task_not_found',
          'A dependency task was not found',
        );
      }

      const dependencies = input.dependsOnTaskIds.map((dependsOnTaskId) =>
          TaskDependencySchema.parse({
            projectId: project.id,
            taskId: task.id,
            dependsOnTaskId,
          }),
        );
      try {
        const replaced = taskRegistry.replaceTaskDependencies(
          project.id,
          task.id,
          dependencies,
          input.expectedRevision,
        );
        publishTaskEvent(
          'task.dependencies_replaced',
          {
            projectId: project.id,
            dependsOnTaskIds: input.dependsOnTaskIds,
          },
          task.id,
        );
        return replaced;
      } catch (error) {
        if (error instanceof TaskRevisionConflictError) {
          return reject(reply, 409, 'revision_conflict', error.message);
        }
        if (error instanceof DependencyGraphError) {
          return reject(
            reply,
            error.code === 'cycle' ? 409 : 400,
            error.code === 'cycle'
              ? 'dependency_cycle'
              : 'invalid_dependency',
            error.message,
          );
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { projectId: string; taskId: string } }>(
    '/api/v1/projects/:projectId/tasks/:taskId/transition',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const task = taskRegistry.getTask(
        request.params.projectId,
        request.params.taskId,
      );
      if (!task) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      const { status, expectedRevision } =
        TaskTransitionRequestSchema.parse(request.body);
      const transition = validateTaskTransition(task, status);
      if (!transition.ok) {
        return reject(
          reply,
          409,
          transition.code,
          transition.message,
        );
      }

      if (status === 'ready') {
        const dependencies = taskRegistry
          .listDependencies(task.projectId)
          .filter((dependency) => dependency.taskId === task.id);
        const tasks = new Map(
          taskRegistry
            .listTasks(task.projectId)
            .map((candidate) => [candidate.id, candidate]),
        );
        if (
          dependencies.some(
            (dependency) =>
              tasks.get(dependency.dependsOnTaskId)?.status !== 'completed',
          )
        ) {
          return reject(
            reply,
            409,
            'dependency_blocked',
            'Every prerequisite task must be completed before this task is ready',
          );
        }
      }

      let updated;
      try {
        updated = taskRegistry.updateTask(
          TaskRecordSchema.parse({
            ...task,
            status,
            updatedAt: new Date().toISOString(),
          }),
          expectedRevision,
        );
      } catch (error) {
        if (error instanceof TaskRevisionConflictError) {
          return reject(reply, 409, 'revision_conflict', error.message);
        }
        throw error;
      }
      publishTaskEvent(
        'task.transitioned',
        {
          projectId: task.projectId,
          fromStatus: task.status,
          toStatus: status,
        },
        task.id,
      );
      return updated;
    },
  );

  app.post<{ Params: { projectId: string; taskId: string } }>(
    '/api/v1/projects/:projectId/tasks/:taskId/assignment',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const task = taskRegistry.getTask(
        request.params.projectId,
        request.params.taskId,
      );
      if (!task) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      if (
        task.status === 'completed' ||
        task.status === 'cancelled' ||
        task.status === 'skipped'
      ) {
        return reject(
          reply,
          409,
          'invalid_transition',
          'Terminal tasks cannot be reassigned',
        );
      }
      const input = TaskAssignmentOverrideRequestSchema.parse(request.body);
      const agent = agentRegistry.get(input.agentId);
      if (!agent) {
        return reject(
          reply,
          404,
          'agent_not_found',
          'Assigned Agent was not found',
        );
      }
      const now = new Date().toISOString();
      let updated;
      try {
        updated = taskRegistry.updateTask(
          TaskRecordSchema.parse({
            ...task,
            assignment: {
              agentId: agent.id,
              source: 'manual',
              reason: input.reason,
              assignedAt: now,
            },
            updatedAt: now,
          }),
          input.expectedRevision,
        );
      } catch (error) {
        if (error instanceof TaskRevisionConflictError) {
          return reject(reply, 409, 'revision_conflict', error.message);
        }
        throw error;
      }
      publishTaskEvent(
        'task.assignment_overridden',
        {
          projectId: task.projectId,
          agentId: agent.id,
          reason: input.reason,
        },
        task.id,
      );
      return updated;
    },
  );

  app.get<{ Params: { projectId: string; taskId: string } }>(
    '/api/v1/projects/:projectId/tasks/:taskId/executions',
    { preHandler: requireSession },
    async (request, reply) => {
      const project = taskRegistry.getProject(request.params.projectId);
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      if (
        !taskRegistry.getTask(project.id, request.params.taskId)
      ) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      return {
        executions: executionStore.listForTask(
          project.id,
          request.params.taskId,
        ),
      };
    },
  );

  app.post<{ Params: { projectId: string; taskId: string } }>(
    '/api/v1/projects/:projectId/tasks/:taskId/executions',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const project = taskRegistry.getProject(request.params.projectId);
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      const task = taskRegistry.getTask(project.id, request.params.taskId);
      if (!task) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      const input = ExecutionStartRequestSchema.parse(request.body);
      try {
        const runtime = await getExecutionRuntime();
        if (!injectedExecutionRuntime && task.assignment.agentId) {
          await configureDescriptorExecutor(
            runtime,
            task.assignment.agentId,
          );
        }
        const result = await runtime.execute({
          projectId: project.id,
          taskId: task.id,
          ...input,
        });
        return result;
      } catch (error) {
        if (error instanceof ExecutionRuntimeError) {
          const status =
            error.code === 'task_not_found' ||
            error.code === 'agent_not_found'
              ? 404
              : 409;
          return reject(reply, status, error.code, error.message);
        }
        throw error;
      }
    },
  );

  const collaborationSnapshot = (projectId: string) => {
    const project = taskRegistry.getProject(projectId);
    if (!project) {
      return null;
    }
    const latest = eventStore.latestId();
    const events = eventStore.listAfter(Math.max(0, latest - 1_000), 1_000);
    return CollaborationSnapshotSchema.parse(
      buildCollaborationSnapshot({
        project,
        agents: agentRegistry.list(),
        tasks: taskRegistry.listTasks(projectId),
        dependencies: taskRegistry.listDependencies(projectId),
        events,
        generatedAt: new Date().toISOString(),
      }),
    );
  };

  app.get<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/collaboration',
    { preHandler: requireSession },
    async (request, reply) => {
      const snapshot = collaborationSnapshot(request.params.projectId);
      return snapshot
        ? snapshot
        : reject(
            reply,
            404,
            'project_not_found',
            'Project was not found',
          );
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/messages',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const project = taskRegistry.getProject(request.params.projectId);
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      const input = UserMessageRequestSchema.parse(request.body);
      if (input.taskId && !taskRegistry.getTask(project.id, input.taskId)) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      const event = eventStore.append({
        eventType: 'collaboration.user_message',
        schemaVersion: '1.0',
        timestamp: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: null,
        taskId: input.taskId ?? null,
        agentInstanceId: null,
        roleId: input.roleId ?? null,
        source: 'local-user',
        severity: 'info',
        payload: {
          projectId: project.id,
          content: input.content,
          roleId: input.roleId ?? null,
        },
        traceContext: {},
      });
      eventBroker.publish(event);
      return reply.status(201).send(event);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/handoffs',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const project = taskRegistry.getProject(request.params.projectId);
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      const input = HandoffRequestSchema.parse(request.body);
      const task = taskRegistry.getTask(project.id, input.taskId);
      if (!task) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      if (!agentRegistry.get(input.toAgentId)) {
        return reject(
          reply,
          404,
          'agent_not_found',
          'Handoff destination Agent was not found',
        );
      }
      if (
        input.fromAgentId &&
        !agentRegistry.get(input.fromAgentId)
      ) {
        return reject(
          reply,
          404,
          'agent_not_found',
          'Handoff source Agent was not found',
        );
      }
      const event = eventStore.append({
        eventType: 'collaboration.handoff_requested',
        schemaVersion: '1.0',
        timestamp: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: null,
        taskId: task.id,
        agentInstanceId: null,
        roleId: null,
        source: 'local-user',
        severity: 'info',
        payload: {
          projectId: project.id,
          taskId: task.id,
          fromAgentId:
            input.fromAgentId ?? task.assignment.agentId ?? null,
          toAgentId: input.toAgentId,
          reason: input.reason,
          accepted: false,
        },
        traceContext: {},
      });
      eventBroker.publish(event);
      return reply.status(201).send(event);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/interventions',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const project = taskRegistry.getProject(request.params.projectId);
      if (!project) {
        return reject(
          reply,
          404,
          'project_not_found',
          'Project was not found',
        );
      }
      const input = InterventionRequestSchema.parse(request.body);
      const task = taskRegistry.getTask(project.id, input.taskId);
      if (!task) {
        return reject(
          reply,
          404,
          'task_not_found',
          'Task was not found',
        );
      }
      if (task.revision !== input.expectedRevision) {
        return reject(
          reply,
          409,
          'revision_conflict',
          `Task revision conflict for ${task.id}: expected ${input.expectedRevision}, actual ${task.revision}`,
        );
      }

      const target =
        input.action === 'pause'
          ? 'blocked'
          : input.action === 'resume'
            ? 'running'
            : 'cancelled';
      const transition = validateTaskTransition(task, target);
      if (!transition.ok) {
        return reject(
          reply,
          409,
          transition.code === 'invalid_transition'
            ? 'invalid_intervention'
            : transition.code,
          transition.message,
        );
      }

      let delivered: boolean | null = true;
      let detail = '';
      let controlApplied = false;
      const result =
        input.action === 'cancel'
          ? await cancellationCoordinator.cancel(task.id, input.reason)
          : input.action === 'pause'
            ? await cancellationCoordinator.pause(task.id, input.reason)
            : await cancellationCoordinator.resume(task.id, input.reason);
      delivered = result.acknowledged;
      controlApplied = result.acknowledged;
      detail = result.detail;
      if (!result.acknowledged) {
        const event = eventStore.append({
          eventType: 'collaboration.intervention_unconfirmed',
          schemaVersion: '1.0',
          timestamp: new Date().toISOString(),
          correlationId: randomUUID(),
          causationId: null,
          taskId: task.id,
          agentInstanceId: task.assignment.agentId,
          roleId: null,
          source: 'local-user',
          severity: 'warning',
          payload: {
            projectId: project.id,
            action: input.action,
            reason: input.reason,
            detail,
            controlStatus: result.status,
          },
          traceContext: {},
        });
        eventBroker.publish(event);
        return reply.status(409).send({
          error: {
            code:
              input.action === 'cancel'
                ? 'cancellation_unconfirmed'
                : 'control_unconfirmed',
            message: detail,
          },
          result: InterventionResultSchema.parse({
            taskId: task.id,
            action: input.action,
            status:
              input.action === 'cancel'
                ? 'cancellation_unconfirmed'
                : 'control_unconfirmed',
            delivered,
            detail,
            eventId: event.eventId,
          }),
        });
      }

      try {
        taskRegistry.updateTask(
          TaskRecordSchema.parse({
            ...task,
            status: target,
            updatedAt: new Date().toISOString(),
          }),
          input.expectedRevision,
        );
      } catch (error) {
        if (
          controlApplied &&
          (input.action === 'pause' || input.action === 'resume')
        ) {
          if (input.action === 'pause') {
            await cancellationCoordinator.resume(
              task.id,
              'Rollback pause after task revision conflict',
            );
          } else {
            await cancellationCoordinator.pause(
              task.id,
              'Rollback resume after task revision conflict',
            );
          }
        }
        if (error instanceof TaskRevisionConflictError) {
          return reject(reply, 409, 'revision_conflict', error.message);
        }
        throw error;
      }
      publishTaskEvent(
        'task.transitioned',
        {
          projectId: project.id,
          fromStatus: task.status,
          toStatus: target,
          intervention: input.action,
        },
        task.id,
      );
      detail =
        input.action === 'pause'
          ? 'Task paused and moved to blocked'
          : input.action === 'resume'
            ? 'Task resumed from blocked'
            : detail || 'Task cancellation acknowledged';
      const event = eventStore.append({
        eventType: 'collaboration.intervention_applied',
        schemaVersion: '1.0',
        timestamp: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: null,
        taskId: task.id,
        agentInstanceId: task.assignment.agentId,
        roleId: null,
        source: 'local-user',
        severity: 'info',
        payload: {
          projectId: project.id,
          action: input.action,
          reason: input.reason,
          detail,
          delivered: true,
          fromStatus: task.status,
          toStatus: target,
        },
        traceContext: {},
      });
      eventBroker.publish(event);
      return InterventionResultSchema.parse({
        taskId: task.id,
        action: input.action,
        status: 'applied',
        delivered,
        detail,
        eventId: event.eventId,
      });
    },
  );

  app.post(
    '/api/v1/roles',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const role = RoleRecordSchema.parse(request.body);
      return reply.status(201).send(agentRegistry.upsertRole(role));
    },
  );

  app.get(
    '/api/v1/role-bindings',
    { preHandler: requireSession },
    async () => ({ bindings: agentRegistry.listRoleBindings() }),
  );

  app.post(
    '/api/v1/role-bindings',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }
      const binding = RoleBindingSchema.parse(request.body);
      return reply.status(201).send(agentRegistry.setRoleBinding(binding));
    },
  );

  app.get<{ Querystring: { after?: string; limit?: string } }>(
    '/api/v1/events',
    { preHandler: requireSession },
    async (request, reply) => {
      const after = Number(request.query.after ?? 0);
      const limit = Number(request.query.limit ?? 200);
      if (!Number.isInteger(after) || after < 0) {
        return reject(reply, 400, 'invalid_query', 'after must be a non-negative integer');
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        return reject(reply, 400, 'invalid_query', 'limit must be between 1 and 500');
      }

      return {
        events: eventStore.listAfter(after, limit),
        latestId: eventStore.latestId(),
      };
    },
  );

  app.get(
    '/api/v1/events/stream',
    { preHandler: requireSession },
    async (request, reply) =>
      openEventStream(
        request,
        reply,
        eventStore,
        eventBroker,
        sseHeartbeatIntervalMs,
      ),
  );

  app.post(
    '/api/v1/diagnostics/ping',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }

      const input = DiagnosticPingRequestSchema.parse(request.body);
      const event = eventStore.append({
        eventType: 'diagnostic.ping',
        schemaVersion: '1.0',
        timestamp: new Date().toISOString(),
        correlationId: input.correlationId ?? randomUUID(),
        causationId: null,
        taskId: null,
        agentInstanceId: null,
        roleId: null,
        source: 'local-user',
        severity: 'info',
        payload: { message: input.message },
        traceContext: {},
      });

      eventBroker.publish(event);
      return reply.status(201).send(event);
    },
  );

  app.post(
    '/api/v1/shutdown',
    { preHandler: requireSession },
    async (request, reply) => {
      if (!assertSameOriginMutation(request, reply)) {
        return;
      }

      requestShutdown();
      return reply.status(202).send({ status: 'shutting_down' });
    },
  );

  app.get('/bootstrap', async (request, reply) => {
    const token =
      typeof request.query === 'object' &&
      request.query !== null &&
      'token' in request.query
        ? String(request.query.token)
        : '';
    const session = sessions.consumeBootstrap(token);
    if (!session) {
      return reject(
        reply,
        401,
        'invalid_bootstrap',
        'bootstrap token is invalid or already used',
      );
    }

    return reply
      .header('set-cookie', sessions.createCookie(session))
      .redirect('/', 302);
  });

  app.get('/', { preHandler: requireSession }, async (_request, reply) => {
    const html = await readFile(path.join(uiDirectory, 'index.html'), 'utf8');
    return reply.type('text/html; charset=utf-8').send(html);
  });
}
