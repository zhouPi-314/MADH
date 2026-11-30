import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentRecord } from '@madh/contracts';

import { createAgentRegistryStore } from '../agents/registry.js';
import { authorizeTaskExecution } from '../agents/authorization.js';
import { createBudgetRuntime } from '../budget/runtime.js';
import { createCancellationCoordinator } from '../collaboration/cancellation.js';
import { createEventStore } from '../persistence/event-store.js';
import { openDatabase } from '../persistence/database.js';
import { createHmacExecutionSigner } from '../execution/evidence.js';
import { createExecutionRuntime } from '../execution/runtime.js';
import { createExecutionStore } from '../execution/store.js';
import { createTaskRegistryStore } from '../tasks/registry.js';
import { buildApp, type ServiceConfig } from './app.js';

const temporaryDirectories: string[] = [];
const host = '127.0.0.1:41234';
const origin = `http://${host}`;
const bootstrapToken = 'bootstrap-token-for-tests';

async function createTestApp(
  requestShutdown = vi.fn(),
): Promise<ReturnType<typeof buildApp>> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-http-'));
  temporaryDirectories.push(directory);
  const uiDirectory = path.join(directory, 'ui');
  await mkdir(uiDirectory, { recursive: true });
  await writeFile(
    path.join(uiDirectory, 'index.html'),
    '<!doctype html><title>MADH test</title>',
  );

  const config: ServiceConfig = {
    host: '127.0.0.1',
    port: 41234,
    dataDirectory: path.join(directory, 'data'),
    uiDirectory,
    bootstrapToken,
    parentPid: null,
  };

  return buildApp(config, { requestShutdown });
}

async function login(app: Awaited<ReturnType<typeof buildApp>>): Promise<string> {
  const response = await app.inject({
    method: 'GET',
    url: `/bootstrap?token=${bootstrapToken}`,
    headers: { host },
  });

  expect(response.statusCode).toBe(302);
  const setCookie = response.headers['set-cookie'];
  expect(Array.isArray(setCookie) ? setCookie[0] : setCookie).toMatch(
    /^madh_session=[^;]+;.*HttpOnly.*SameSite=Strict/i,
  );
  return String(Array.isArray(setCookie) ? setCookie[0] : setCookie).split(
    ';',
  )[0] as string;
}

function mutationHeaders(session: string, requestOrigin = origin) {
  return {
    host,
    origin: requestOrigin,
    cookie: session,
    'x-madh-request': '1',
    'content-type': 'application/json',
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('security policy', () => {
  it('rejects a non-loopback Host header', async () => {
    const app = await createTestApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { host: 'evil.example' },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({
        error: { code: 'host_rejected' },
      });
    } finally {
      await app.close();
    }
  });

  it('sets restrictive response headers', async () => {
    const app = await createTestApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { host },
      });

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.headers['referrer-policy']).toBe('no-referrer');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(response.headers['cross-origin-resource-policy']).toBe(
        'same-origin',
      );
      expect(response.headers['permissions-policy']).toContain('camera=()');
      expect(response.headers['content-security-policy']).toContain(
        "default-src 'self'",
      );
    } finally {
      await app.close();
    }
  });
});

describe('session bootstrap and authentication', () => {
  it('serves health without a session', async () => {
    const app = await createTestApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { host },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: 'ok',
        service: 'madh-core',
        schemaVersion: '1.0',
      });
    } finally {
      await app.close();
    }
  });

  it('rejects status without a session', async () => {
    const app = await createTestApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: { host },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({
        error: { code: 'unauthorized' },
      });
    } finally {
      await app.close();
    }
  });

  it('sets a strict HttpOnly cookie and consumes the bootstrap token once', async () => {
    const app = await createTestApp();
    try {
      await login(app);
      const secondAttempt = await app.inject({
        method: 'GET',
        url: `/bootstrap?token=${bootstrapToken}`,
        headers: { host },
      });

      expect(secondAttempt.statusCode).toBe(401);
      expect(secondAttempt.json()).toMatchObject({
        error: { code: 'invalid_bootstrap' },
      });
    } finally {
      await app.close();
    }
  });
});

describe('mutation protection', () => {
  it('rejects a cross-origin mutation', async () => {
    const app = await createTestApp();
    try {
      const session = await login(app);
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/diagnostics/ping',
        headers: mutationHeaders(session, 'https://evil.example'),
        payload: { message: 'hello' },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({
        error: { code: 'origin_rejected' },
      });
    } finally {
      await app.close();
    }
  });

  it('returns a stable error code for malformed JSON', async () => {
    const app = await createTestApp();
    try {
      const session = await login(app);
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/diagnostics/ping',
        headers: mutationHeaders(session),
        payload: '{"message":',
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: 'invalid_json' },
      });
    } finally {
      await app.close();
    }
  });

  it('requires an authenticated same-origin shutdown request', async () => {
    const requestShutdown = vi.fn();
    const app = await createTestApp(requestShutdown);
    try {
      const unauthorized = await app.inject({
        method: 'POST',
        url: '/api/v1/shutdown',
        headers: {
          host,
          origin,
          'x-madh-request': '1',
          'content-type': 'application/json',
        },
        payload: {},
      });
      expect(unauthorized.statusCode).toBe(401);

      const session = await login(app);
      const authorized = await app.inject({
        method: 'POST',
        url: '/api/v1/shutdown',
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(authorized.statusCode).toBe(202);
      expect(requestShutdown).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
});

describe('Agent registry API', () => {
  it('discovers a configured CLI candidate and returns it from the registry', async () => {
    const requestShutdown = vi.fn();
    const runtime = await mkdtemp(path.join(tmpdir(), 'madh-agent-api-'));
    temporaryDirectories.push(runtime);
    const uiDirectory = path.join(runtime, 'ui');
    const fixture = path.join(runtime, 'version.mjs');
    const descriptorsPath = path.join(runtime, 'agents.json');
    await mkdir(uiDirectory, { recursive: true });
    await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');
    await writeFile(fixture, "console.log('4.5.6');\n");
    await writeFile(
      descriptorsPath,
      JSON.stringify({
        version: '1.0',
        agents: [
          {
            id: 'agent.fixture',
            displayName: 'Fixture Agent',
            provider: 'Fixture',
            kind: 'cli',
            adapterId: 'cli-process',
            executablePath: process.execPath,
            versionArgs: [fixture, '--version'],
            versionPattern: '^(\\d+\\.\\d+\\.\\d+)$',
            authStatus: 'unknown',
            costClass: 'unknown',
            timeoutMs: 2_000,
          },
        ],
      }),
    );
    const app = await buildApp(
      {
        host: '127.0.0.1',
        port: 41234,
        dataDirectory: path.join(runtime, 'data'),
        uiDirectory,
        bootstrapToken,
        parentPid: null,
        agentDescriptorsPath: descriptorsPath,
      },
      { requestShutdown },
    );

    try {
      const session = await login(app);
      const discovery = await app.inject({
        method: 'POST',
        url: '/api/v1/agents/discover',
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(discovery.statusCode).toBe(200);
      expect(discovery.json()).toMatchObject({
        agents: [
          {
            id: 'agent.fixture',
            version: '4.5.6',
            verificationLevel: 'executable',
          },
        ],
      });

      const list = await app.inject({
        method: 'GET',
        url: '/api/v1/agents',
        headers: { host, cookie: session },
      });
      expect(list.statusCode).toBe(200);
      expect(list.json()).toMatchObject({
        agents: [{ id: 'agent.fixture' }],
      });

      const missing = await app.inject({
        method: 'GET',
        url: '/api/v1/agents/agent.missing',
        headers: { host, cookie: session },
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('keeps roles separate from Agent instances and persists bindings', async () => {
    const app = await createTestApp();
    try {
      const session = await login(app);
      const roleResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: mutationHeaders(session),
        payload: {
          id: 'role.reviewer',
          name: 'Reviewer',
          description: 'Reviews work',
          permissions: ['task.review'],
        },
      });
      expect(roleResponse.statusCode).toBe(201);

      const roles = await app.inject({
        method: 'GET',
        url: '/api/v1/roles',
        headers: { host, cookie: session },
      });
      expect(roles.json()).toMatchObject({
        roles: [{ id: 'role.reviewer', name: 'Reviewer' }],
      });
    } finally {
      await app.close();
    }
  });
});

describe('Environment Center API', () => {
  it('requires a local session for every environment endpoint', async () => {
    const app = await createTestApp();
    try {
      const requests = [
        { method: 'GET' as const, url: '/api/v1/environment' },
        { method: 'GET' as const, url: '/api/v1/environment/capabilities' },
        { method: 'GET' as const, url: '/api/v1/environment/report' },
        { method: 'POST' as const, url: '/api/v1/environment/discover' },
      ];

      for (const request of requests) {
        const response = await app.inject({
          ...request,
          headers: { host },
        });
        expect(response.statusCode, request.url).toBe(401);
        expect(response.json()).toMatchObject({
          error: { code: 'unauthorized' },
        });
      }
    } finally {
      await app.close();
    }
  });

  it('discovers, lists, projects capabilities, and exports a registry report', async () => {
    const runtime = await mkdtemp(path.join(tmpdir(), 'madh-env-api-'));
    temporaryDirectories.push(runtime);
    const uiDirectory = path.join(runtime, 'ui');
    const fixture = path.join(runtime, 'version.mjs');
    const descriptorsPath = path.join(runtime, 'environment.json');
    await mkdir(uiDirectory, { recursive: true });
    await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');
    await writeFile(fixture, "console.log('1.2.3');\n");
    await writeFile(
      descriptorsPath,
      JSON.stringify({
        version: '1.0',
        includeDefaults: false,
        tools: [
          {
            id: 'runtime.fixture',
            displayName: 'Fixture Runtime',
            category: 'runtime',
            commands: [],
            extraPaths: [process.execPath],
            versionArgs: [fixture],
            versionPattern: '^(\\d+\\.\\d+\\.\\d+)$',
            minimumVersion: '1.0.0',
            provides: [
              {
                id: 'fixture.runtime',
                name: 'Fixture runtime',
              },
            ],
          },
        ],
      }),
    );
    const app = await buildApp({
      host: '127.0.0.1',
      port: 41234,
      dataDirectory: path.join(runtime, 'data'),
      uiDirectory,
      bootstrapToken,
      parentPid: null,
      environmentDescriptorsPath: descriptorsPath,
    });

    try {
      const session = await login(app);
      const discovery = await app.inject({
        method: 'POST',
        url: '/api/v1/environment/discover',
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(discovery.statusCode).toBe(200);
      expect(discovery.json()).toMatchObject({
        tools: [
          {
            id: 'runtime.fixture',
            state: 'ready',
            version: '1.2.3',
          },
        ],
      });

      const registry = await app.inject({
        method: 'GET',
        url: '/api/v1/environment',
        headers: { host, cookie: session },
      });
      expect(registry.statusCode).toBe(200);
      expect(registry.json()).toMatchObject({
        schemaVersion: '1.0',
        tools: [{ id: 'runtime.fixture' }],
      });

      const capabilities = await app.inject({
        method: 'GET',
        url: '/api/v1/environment/capabilities',
        headers: { host, cookie: session },
      });
      expect(capabilities.json()).toMatchObject({
        capabilities: [
          {
            id: 'fixture.runtime',
            supported: true,
            evidence: ['runtime.fixture'],
          },
        ],
      });

      const report = await app.inject({
        method: 'GET',
        url: '/api/v1/environment/report',
        headers: { host, cookie: session },
      });
      expect(report.statusCode).toBe(200);
      expect(report.headers['content-disposition']).toContain(
        'madh-environment-report.json',
      );
      expect(report.json()).toMatchObject({
        tools: [{ id: 'runtime.fixture' }],
      });
    } finally {
      await app.close();
    }
  });

  it('replaces stale API registry rows on each discovery scan', async () => {
    const runtime = await mkdtemp(path.join(tmpdir(), 'madh-env-api-replace-'));
    temporaryDirectories.push(runtime);
    const uiDirectory = path.join(runtime, 'ui');
    const firstFixture = path.join(runtime, 'first-version.mjs');
    const secondFixture = path.join(runtime, 'second-version.mjs');
    const descriptorsPath = path.join(runtime, 'environment.json');
    await mkdir(uiDirectory, { recursive: true });
    await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');
    await writeFile(firstFixture, "console.log('1.0.0');\n");
    await writeFile(secondFixture, "console.log('2.0.0');\n");

    async function writeDescriptor(fixture: string): Promise<void> {
      await writeFile(
        descriptorsPath,
        JSON.stringify({
          version: '1.0',
          includeDefaults: false,
          tools: [
            {
              id: 'runtime.fixture',
              displayName: 'Fixture Runtime',
              category: 'runtime',
              commands: [],
              extraPaths: [process.execPath],
              versionArgs: [fixture],
              versionPattern: '^(\\d+\\.\\d+\\.\\d+)$',
            },
          ],
        }),
      );
    }

    await writeDescriptor(firstFixture);
    const app = await buildApp({
      host: '127.0.0.1',
      port: 41234,
      dataDirectory: path.join(runtime, 'data'),
      uiDirectory,
      bootstrapToken,
      parentPid: null,
      environmentDescriptorsPath: descriptorsPath,
    });

    try {
      const session = await login(app);
      const firstScan = await app.inject({
        method: 'POST',
        url: '/api/v1/environment/discover',
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(firstScan.json()).toMatchObject({
        tools: [{ id: 'runtime.fixture', version: '1.0.0' }],
      });

      await writeDescriptor(secondFixture);
      const secondScan = await app.inject({
        method: 'POST',
        url: '/api/v1/environment/discover',
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(secondScan.json()).toMatchObject({
        tools: [{ id: 'runtime.fixture', version: '2.0.0' }],
      });

      const registry = await app.inject({
        method: 'GET',
        url: '/api/v1/environment',
        headers: { host, cookie: session },
      });
      expect(registry.json()).toMatchObject({
        tools: [
          {
            id: 'runtime.fixture',
            displayName: 'Fixture Runtime',
            version: '2.0.0',
          },
        ],
      });
    } finally {
      await app.close();
    }
  });
});

describe('Task Graph API', () => {
  it('requires a local session for project and task routes', async () => {
    const app = await createTestApp();
    try {
      for (const url of [
        '/api/v1/projects',
        '/api/v1/projects/project.x/snapshot',
        '/api/v1/projects/project.x/collaboration',
      ]) {
        const response = await app.inject({
          method: 'GET',
          url,
          headers: { host },
        });
        expect(response.statusCode).toBe(401);
      }
      const create = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: { host },
        payload: { name: 'Unauthorized project' },
      });
      expect(create.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('plans, validates, recommends, assigns, and audits a project task graph', async () => {
    const runtime = await mkdtemp(path.join(tmpdir(), 'madh-task-api-'));
    temporaryDirectories.push(runtime);
    const uiDirectory = path.join(runtime, 'ui');
    const fixture = path.join(runtime, 'agent-version.mjs');
    const agentDescriptorsPath = path.join(runtime, 'agents.json');
    await mkdir(uiDirectory, { recursive: true });
    await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');
    await writeFile(fixture, "console.log('3.2.1');\n");
    await writeFile(
      agentDescriptorsPath,
      JSON.stringify({
        version: '1.0',
        agents: [
          {
            id: 'agent.fixture',
            displayName: 'Fixture Agent',
            provider: 'Fixture',
            kind: 'cli',
            adapterId: 'cli-process',
            executablePath: process.execPath,
            versionArgs: [fixture],
            versionPattern: '^(\\d+\\.\\d+\\.\\d+)$',
            authStatus: 'not_required',
            costClass: 'local_compute',
            timeoutMs: 2_000,
          },
        ],
      }),
    );
    const cancellationCoordinator = createCancellationCoordinator();
    const app = await buildApp({
      host: '127.0.0.1',
      port: 41234,
      dataDirectory: path.join(runtime, 'data'),
      uiDirectory,
      bootstrapToken,
      parentPid: null,
      agentDescriptorsPath,
    }, {
      cancellationCoordinator,
    });

    try {
      const session = await login(app);
      const discovery = await app.inject({
        method: 'POST',
        url: '/api/v1/agents/discover',
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(discovery.statusCode).toBe(200);
      expect(discovery.json()).toMatchObject({
        agents: [{ id: 'agent.fixture' }],
      });

      const projectResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: mutationHeaders(session),
        payload: {
          name: 'Task graph project',
          description: 'Exercises S4 planning.',
          workspaceRoot: runtime,
        },
      });
      expect(projectResponse.statusCode).toBe(201);
      const projectId = projectResponse.json().id as string;

      async function createTask(
        title: string,
        overrides: Record<string, unknown> = {},
      ) {
        return app.inject({
          method: 'POST',
          url: `/api/v1/projects/${projectId}/tasks`,
          headers: mutationHeaders(session),
          payload: {
            title,
            description: '',
            priority: 'high',
            weight: 5,
            requiredCapabilities: ['cli.execute'],
            ...overrides,
          },
        });
      }

      const prerequisiteResponse = await createTask('Persistence');
      const dependentResponse = await createTask('API', {
        priority: 'critical',
        weight: 8,
      });
      expect(prerequisiteResponse.statusCode).toBe(201);
      expect(dependentResponse.statusCode).toBe(201);
      const prerequisiteId = prerequisiteResponse.json().id as string;
      const dependentId = dependentResponse.json().id as string;
      let prerequisiteRevision = prerequisiteResponse.json()
        .revision as number;
      let dependentRevision = dependentResponse.json().revision as number;

      const firstParent = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision,
          parentTaskId: dependentId,
        },
      });
      expect(firstParent.statusCode).toBe(200);
      prerequisiteRevision = firstParent.json().revision as number;
      const hierarchyCycle = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}/tasks/${dependentId}`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: dependentRevision,
          parentTaskId: prerequisiteId,
        },
      });
      expect(hierarchyCycle.statusCode).toBe(409);
      expect(hierarchyCycle.json()).toMatchObject({
        error: { code: 'task_hierarchy_cycle' },
      });

      const firstDependency = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}/dependencies`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision,
          dependsOnTaskIds: [dependentId],
        },
      });
      expect(firstDependency.statusCode).toBe(200);
      prerequisiteRevision = firstDependency.json().task.revision as number;

      const cycle = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${projectId}/tasks/${dependentId}/dependencies`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: dependentRevision,
          dependsOnTaskIds: [prerequisiteId],
        },
      });
      expect(cycle.statusCode).toBe(409);
      expect(cycle.json()).toMatchObject({
        error: { code: 'dependency_cycle' },
      });

      const unchanged = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/snapshot`,
        headers: { host, cookie: session },
      });
      expect(unchanged.json()).toMatchObject({
        dependencies: [
          {
            taskId: prerequisiteId,
            dependsOnTaskId: dependentId,
          },
        ],
      });

      const clearDependency = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}/dependencies`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision,
          dependsOnTaskIds: [],
        },
      });
      expect(clearDependency.statusCode).toBe(200);
      prerequisiteRevision = clearDependency.json().task.revision as number;
      const assignDependency = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${projectId}/tasks/${dependentId}/dependencies`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: dependentRevision,
          dependsOnTaskIds: [prerequisiteId],
        },
      });
      expect(assignDependency.statusCode).toBe(200);
      dependentRevision = assignDependency.json().task.revision as number;

      const invalidTransition = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}/transition`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision,
          status: 'running',
        },
      });
      expect(invalidTransition.statusCode).toBe(409);
      expect(invalidTransition.json()).toMatchObject({
        error: { code: 'invalid_transition' },
      });

      for (const status of ['planned', 'ready']) {
        const response = await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}/transition`,
          headers: mutationHeaders(session),
          payload: {
            expectedRevision: prerequisiteRevision,
            status,
          },
        });
        expect(response.statusCode).toBe(200);
        prerequisiteRevision = response.json().revision as number;
      }

      const scheduled = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/snapshot`,
        headers: { host, cookie: session },
      });
      expect(scheduled.json()).toMatchObject({
        progress: { completion: 0, known: true, totalWeight: 13 },
        scheduledTasks: [
          {
            taskId: prerequisiteId,
            recommendations: [{ agentId: 'agent.fixture' }],
            missingCapabilities: [],
          },
        ],
      });

      for (const status of ['running', 'review']) {
        const response = await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}/transition`,
          headers: mutationHeaders(session),
          payload: {
            expectedRevision: prerequisiteRevision,
            status,
          },
        });
        expect(response.statusCode).toBe(200);
        prerequisiteRevision = response.json().revision as number;
      }

      const incomplete = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}/transition`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision,
          status: 'completed',
        },
      });
      expect(incomplete.statusCode).toBe(409);
      expect(incomplete.json()).toMatchObject({
        error: { code: 'acceptance_incomplete' },
      });

      const patch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision,
          completion: 1,
          reviewStatus: 'approved',
          acceptanceGates: [
            {
              id: 'gate.tests',
              name: 'Tests pass',
              kind: 'test',
              status: 'passed',
              evidence: '14 tests passed',
            },
          ],
        },
      });
      expect(patch.statusCode).toBe(200);
      prerequisiteRevision = patch.json().revision as number;

      const stalePatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision - 1,
          title: 'Stale overwrite attempt',
        },
      });
      expect(stalePatch.statusCode).toBe(409);
      expect(stalePatch.json()).toMatchObject({
        error: { code: 'revision_conflict' },
      });

      const complete = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks/${prerequisiteId}/transition`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: prerequisiteRevision,
          status: 'completed',
        },
      });
      expect(complete.statusCode).toBe(200);
      prerequisiteRevision = complete.json().revision as number;

      const assignment = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks/${dependentId}/assignment`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: dependentRevision,
          agentId: 'agent.fixture',
          reason: 'User selected the verified local Agent.',
        },
      });
      expect(assignment.statusCode).toBe(200);
      dependentRevision = assignment.json().revision as number;
      expect(assignment.json()).toMatchObject({
        assignment: {
          agentId: 'agent.fixture',
          source: 'manual',
          reason: 'User selected the verified local Agent.',
        },
      });

      const userMessage = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/messages`,
        headers: mutationHeaders(session),
        payload: {
          content: 'Proceed with the dependent task.',
          taskId: dependentId,
        },
      });
      expect(userMessage.statusCode).toBe(201);

      const handoff = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/handoffs`,
        headers: mutationHeaders(session),
        payload: {
          taskId: dependentId,
          toAgentId: 'agent.fixture',
          reason: 'Continue implementation with the verified local Agent.',
        },
      });
      expect(handoff.statusCode).toBe(201);

      for (const status of ['planned', 'ready', 'running']) {
        const response = await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${projectId}/tasks/${dependentId}/transition`,
          headers: mutationHeaders(session),
          payload: {
            expectedRevision: dependentRevision,
            status,
          },
        });
        expect(response.statusCode).toBe(200);
        dependentRevision = response.json().revision as number;
      }

      const pauseController = vi.fn(async () => ({
        acknowledged: true,
        detail: 'Fixture executor suspended.',
      }));
      const resumeController = vi.fn(async () => ({
        acknowledged: true,
        detail: 'Fixture executor resumed.',
      }));
      cancellationCoordinator.register(dependentId, {
        cancel: vi.fn(async () => ({
          acknowledged: true,
          detail: 'Fixture executor stopped.',
        })),
        pause: pauseController,
        resume: resumeController,
      });
      const pause = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/interventions`,
        headers: mutationHeaders(session),
        payload: {
          taskId: dependentId,
          expectedRevision: dependentRevision,
          action: 'pause',
          reason: 'Review the next step first.',
        },
      });
      expect(pause.statusCode).toBe(200);
      dependentRevision += 1;
      expect(pause.json()).toMatchObject({
        action: 'pause',
        status: 'applied',
        delivered: true,
      });
      expect(pauseController).toHaveBeenCalledOnce();

      const resume = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/interventions`,
        headers: mutationHeaders(session),
        payload: {
          taskId: dependentId,
          expectedRevision: dependentRevision,
          action: 'resume',
          reason: 'Continue.',
        },
      });
      expect(resume.json()).toMatchObject({ status: 'applied' });
      expect(resumeController).toHaveBeenCalledOnce();
      dependentRevision += 1;

      const cancelController = vi.fn(async () => ({
          acknowledged: true,
          detail: 'Fixture executor stopped.',
        }));
      cancellationCoordinator.register(dependentId, {
        cancel: cancelController,
        pause: pauseController,
        resume: resumeController,
      });
      const cancel = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/interventions`,
        headers: mutationHeaders(session),
        payload: {
          taskId: dependentId,
          expectedRevision: dependentRevision,
          action: 'cancel',
          reason: 'User cancelled the task.',
        },
      });
      expect(cancel.statusCode).toBe(200);
      dependentRevision += 1;
      expect(cancel.json()).toMatchObject({
        action: 'cancel',
        status: 'applied',
        delivered: true,
      });
      const repeatedCancel = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/interventions`,
        headers: mutationHeaders(session),
        payload: {
          taskId: dependentId,
          expectedRevision: dependentRevision,
          action: 'cancel',
          reason: 'Repeat cancellation must not reach the executor.',
        },
      });
      expect(repeatedCancel.statusCode).toBe(409);
      expect(cancelController).toHaveBeenCalledTimes(1);

      const collaboration = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/collaboration`,
        headers: { host, cookie: session },
      });
      expect(collaboration.statusCode).toBe(200);
      expect(collaboration.json()).toMatchObject({
        agents: [{ id: 'agent.fixture', displayName: 'Fixture Agent' }],
        tasks: expect.arrayContaining([
          expect.objectContaining({
            id: dependentId,
            status: 'cancelled',
          }),
        ]),
        messages: expect.arrayContaining([
          expect.objectContaining({ sourceType: 'user' }),
          expect.objectContaining({
            messageType: 'collaboration.handoff_requested',
          }),
          expect.objectContaining({
            messageType: 'collaboration.intervention_applied',
          }),
        ]),
      });

      const events = await app.inject({
        method: 'GET',
        url: '/api/v1/events?after=0&limit=500',
        headers: { host, cookie: session },
      });
      expect(
        events
          .json()
          .events.map((event: { eventType: string }) => event.eventType),
      ).toEqual(
        expect.arrayContaining([
          'project.created',
          'task.created',
          'task.dependencies_replaced',
          'task.transitioned',
          'task.updated',
          'task.assignment_overridden',
          'collaboration.user_message',
          'collaboration.handoff_requested',
          'collaboration.intervention_applied',
        ]),
      );

      const archive = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/archive`,
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(archive.statusCode).toBe(200);
      expect(archive.json()).toMatchObject({ status: 'archived' });
    } finally {
      await app.close();
    }
  });

  it('rejects a non-absolute project workspace before persisting it', async () => {
    const app = await createTestApp();
    try {
      const session = await login(app);
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: mutationHeaders(session),
        payload: {
          name: 'Unsafe workspace',
          description: '',
          workspaceRoot: 'relative\\project',
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: 'invalid_workspace' },
      });
      const projects = await app.inject({
        method: 'GET',
        url: '/api/v1/projects',
        headers: { host, cookie: session },
      });
      expect(projects.json()).toEqual({ projects: [] });
    } finally {
      await app.close();
    }
  });
});

describe('Backup API', () => {
  it('creates, verifies, lists, and schedules a restore', async () => {
    const app = await createTestApp();
    try {
      const unauthorized = await app.inject({
        method: 'GET',
        url: '/api/v1/backups',
        headers: { host },
      });
      expect(unauthorized.statusCode).toBe(401);

      const session = await login(app);
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/backups',
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({
        integrity: 'verified',
        databaseBytes: expect.any(Number),
      });
      const backupId = created.json().id as string;

      const list = await app.inject({
        method: 'GET',
        url: '/api/v1/backups',
        headers: { host, cookie: session },
      });
      expect(list.json()).toMatchObject({
        backups: [{ id: backupId }],
      });

      const verified = await app.inject({
        method: 'GET',
        url: `/api/v1/backups/${backupId}/verify`,
        headers: { host, cookie: session },
      });
      expect(verified.json()).toMatchObject({
        verified: true,
        manifest: { id: backupId },
      });

      const restore = await app.inject({
        method: 'POST',
        url: `/api/v1/backups/${backupId}/restore`,
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(restore.statusCode).toBe(202);
      expect(restore.json()).toMatchObject({
        backupId,
        status: 'pending_restart',
        requiresRestart: true,
      });
    } finally {
      await app.close();
    }
  });
});

describe('Plugin API', () => {
  it('installs, enables, invokes, and uninstalls the safe built-in plugin', async () => {
    const app = await createTestApp();
    try {
      const unauthorized = await app.inject({
        method: 'GET',
        url: '/api/v1/plugins/catalog',
        headers: { host },
      });
      expect(unauthorized.statusCode).toBe(401);

      const session = await login(app);
      const catalog = await app.inject({
        method: 'GET',
        url: '/api/v1/plugins/catalog',
        headers: { host, cookie: session },
      });
      expect(catalog.statusCode).toBe(200);
      expect(catalog.json()).toMatchObject({
        plugins: [
          {
            manifest: {
              id: 'plugin.markdown-report',
              permissions: ['report.content'],
            },
            installed: null,
            available: true,
          },
        ],
      });

      const pluginId = 'plugin.markdown-report';
      const installed = await app.inject({
        method: 'POST',
        url: `/api/v1/plugins/${pluginId}/install`,
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(installed.statusCode).toBe(201);
      expect(installed.json()).toMatchObject({
        status: 'installed',
        grantedPermissions: [],
      });

      const configured = await app.inject({
        method: 'POST',
        url: `/api/v1/plugins/${pluginId}/permissions`,
        headers: mutationHeaders(session),
        payload: { permissions: ['report.content'] },
      });
      expect(configured.json()).toMatchObject({
        status: 'configured',
        grantedPermissions: ['report.content'],
      });

      const enabled = await app.inject({
        method: 'POST',
        url: `/api/v1/plugins/${pluginId}/enable`,
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(enabled.json()).toMatchObject({ status: 'enabled' });

      const invocation = await app.inject({
        method: 'POST',
        url: `/api/v1/plugins/${pluginId}/invoke`,
        headers: mutationHeaders(session),
        payload: {
          operation: 'render_markdown',
          title: 'S8 plugin verification',
          summary: 'Declarative local output.',
          sections: [
            {
              heading: 'Budget',
              content: 'The plugin call passed through the local budget gate.',
            },
          ],
          estimatedInputTokens: 100,
          estimatedOutputTokens: 100,
          requestedDurationMs: 1_000,
        },
      });
      expect(invocation.statusCode).toBe(200);
      expect(invocation.json()).toMatchObject({
        pluginId,
        operation: 'render_markdown',
        usageTrust: 'estimated',
      });
      expect(invocation.json().output).toContain('# S8 plugin verification');

      const budget = await app.inject({
        method: 'GET',
        url: '/api/v1/budget',
        headers: { host, cookie: session },
      });
      expect(budget.json()).toMatchObject({
        summary: {
          usedEstimatedTokens: expect.any(Number),
          calls: 1,
          activeCalls: 0,
        },
      });

      const removed = await app.inject({
        method: 'DELETE',
        url: `/api/v1/plugins/${pluginId}`,
        headers: mutationHeaders(session),
        payload: {},
      });
      expect(removed.statusCode).toBe(204);
      const installedList = await app.inject({
        method: 'GET',
        url: '/api/v1/plugins',
        headers: { host, cookie: session },
      });
      expect(installedList.json()).toEqual({ plugins: [] });

      const importedManifest = {
        ...catalog.json().plugins[0].manifest,
        id: 'plugin.local-import',
        name: 'Local imported report',
        source: 'local',
      };
      const imported = await app.inject({
        method: 'POST',
        url: '/api/v1/plugins/import',
        headers: mutationHeaders(session),
        payload: importedManifest,
      });
      expect(imported.statusCode).toBe(201);
      expect(imported.json()).toMatchObject({
        manifest: {
          id: 'plugin.local-import',
          source: 'local',
        },
        status: 'installed',
      });
    } finally {
      await app.close();
    }
  });
});

describe('Decision API', () => {
  it('creates, replays, and overrides an auditable decision', async () => {
    const app = await createTestApp();
    try {
      const unauthorized = await app.inject({
        method: 'GET',
        url: '/api/v1/decisions',
        headers: { host },
      });
      expect(unauthorized.statusCode).toBe(401);

      const session = await login(app);
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/decisions',
        headers: mutationHeaders(session),
        payload: {
          question: 'Which local implementation should proceed?',
          strategy: 'predictive',
          candidates: [
            {
              id: 'candidate.a',
              title: 'Local queue',
              description: '',
              evidenceScore: 90,
              risk: 20,
              estimatedCostUsd: null,
              estimatedDurationMs: 60_000,
            },
            {
              id: 'candidate.b',
              title: 'Remote queue',
              description: '',
              evidenceScore: 70,
              risk: 50,
              estimatedCostUsd: 0.5,
              estimatedDurationMs: 30_000,
            },
          ],
          votes: [],
          constraints: {
            maxRisk: 80,
            maxCostUsd: null,
            maxDurationMs: null,
            votingMaxRounds: 3,
          },
        },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({
        strategy: 'predictive',
        strategyUsed: 'predictive',
        status: 'active',
        result: {
          selectedCandidateId: 'candidate.a',
          degradedToBaseline: true,
          modelStatus: 'untrained',
        },
      });
      const decisionId = created.json().id as string;

      const list = await app.inject({
        method: 'GET',
        url: '/api/v1/decisions',
        headers: { host, cookie: session },
      });
      expect(list.json()).toMatchObject({
        decisions: [{ id: decisionId }],
      });

      const detail = await app.inject({
        method: 'GET',
        url: `/api/v1/decisions/${decisionId}`,
        headers: { host, cookie: session },
      });
      expect(detail.json()).toMatchObject({
        id: decisionId,
        result: { selectedCandidateId: 'candidate.a' },
      });

      const override = await app.inject({
        method: 'POST',
        url: `/api/v1/decisions/${decisionId}/override`,
        headers: mutationHeaders(session),
        payload: {
          selectedCandidateId: 'candidate.b',
          reason: 'A new organizational constraint requires the remote path.',
        },
      });
      expect(override.statusCode).toBe(200);
      expect(override.json()).toMatchObject({
        status: 'overridden',
        result: { selectedCandidateId: 'candidate.a' },
        override: {
          selectedCandidateId: 'candidate.b',
          reviewer: 'local-user',
        },
      });

      const repeated = await app.inject({
        method: 'POST',
        url: `/api/v1/decisions/${decisionId}/override`,
        headers: mutationHeaders(session),
        payload: {
          selectedCandidateId: 'candidate.a',
          reason: 'Repeat override must fail.',
        },
      });
      expect(repeated.statusCode).toBe(409);
      expect(repeated.json()).toMatchObject({
        error: { code: 'decision_override_conflict' },
      });

      const events = await app.inject({
        method: 'GET',
        url: '/api/v1/events?after=0&limit=500',
        headers: { host, cookie: session },
      });
      expect(
        events
          .json()
          .events.map((event: { eventType: string }) => event.eventType),
      ).toEqual(
        expect.arrayContaining([
          'decision.created',
          'decision.overridden',
        ]),
      );
    } finally {
      await app.close();
    }
  });
});

describe('Execution API', () => {
  it('executes an assigned callable Agent with budget, evidence, and collaboration', async () => {
    const runtimeDirectory = await mkdtemp(
      path.join(tmpdir(), 'madh-execution-api-'),
    );
    temporaryDirectories.push(runtimeDirectory);
    const uiDirectory = path.join(runtimeDirectory, 'ui');
    await mkdir(uiDirectory, { recursive: true });
    await writeFile(path.join(uiDirectory, 'index.html'), '<title>MADH</title>');

    const database = openDatabase(runtimeDirectory);
    const eventStore = createEventStore(database);
    const agentRegistry = createAgentRegistryStore(database);
    const taskRegistry = createTaskRegistryStore(database);
    const executionStore = createExecutionStore(database);
    const cancellationCoordinator = createCancellationCoordinator();
    const budgetRuntime = createBudgetRuntime();
    const signer = createHmacExecutionSigner(
      'http-execution-test-secret-0123456789',
    );
    const observedAt = '2026-11-29T05:00:00.000Z';
    const agent: AgentRecord = {
      id: 'agent.execution-fixture',
      displayName: 'Execution Fixture',
      provider: 'Fixture',
      kind: 'cli',
      adapterId: 'adapter.execution-fixture',
      source: 'test',
      version: '1.0.0',
      installLocation: 'C:\\fixture\\agent.exe',
      endpoint: null,
      authStatus: 'not_required',
      verificationLevel: 'callable',
      health: 'healthy',
      costClass: 'local_compute',
      capabilities: [
        {
          id: 'cli.execute',
          name: 'CLI execution',
          supported: true,
          evidence: 'Protocol probe passed',
        },
      ],
      evidence: [
        {
          kind: 'protocol',
          source: 'fixture',
          summary: 'Protocol probe passed',
          observedAt,
        },
      ],
      lastCheckedAt: observedAt,
    };
    agentRegistry.upsert(agent);
    agentRegistry.upsertRole({
      id: 'role.executor',
      name: 'Executor',
      description: 'Runs scoped execution fixtures',
      permissions: ['workspace.read', 'workspace.write', 'process.spawn'],
    });
    agentRegistry.setRoleBinding({
      roleId: 'role.executor',
      agentId: agent.id,
      enabled: true,
    });
    const executionRuntime = createExecutionRuntime({
      agentRegistry,
      taskRegistry,
      budgetRuntime,
      cancellationCoordinator,
      executionStore,
      signer,
      authorize: (task, agentId) =>
        authorizeTaskExecution(
          task,
          agentId,
          agentRegistry.listRoles(),
          agentRegistry.listRoleBindings(),
        ),
      appendEvent(event) {
        eventStore.append({
          eventType: event.eventType,
          schemaVersion: '1.0',
          timestamp: new Date().toISOString(),
          correlationId: 'execution-api-test',
          causationId: null,
          taskId: event.taskId,
          agentInstanceId: event.agentInstanceId,
          roleId: null,
          source: 'agent-executor',
          severity: event.severity,
          payload: event.payload,
          traceContext: {},
        });
      },
    });
    executionRuntime.register({
      agentId: agent.id,
      adapterId: agent.adapterId,
      async execute(request) {
        expect(request.instruction).toBe('Implement the HTTP execution task.');
        return {
          summary: 'HTTP execution completed with one verified artifact.',
          artifacts: ['src/http-execution.ts'],
          testResults: ['execution adapter fixture passed'],
          usage: {
            trust: 'actual',
            inputTokens: 12,
            outputTokens: 8,
            costUsd: null,
            durationMs: 5,
          },
        };
      },
    });

    const app = await buildApp(
      {
        host: '127.0.0.1',
        port: 41234,
        dataDirectory: runtimeDirectory,
        uiDirectory,
        bootstrapToken,
        parentPid: null,
      },
      {
        database,
        eventStore,
        agentRegistry,
        taskRegistry,
        cancellationCoordinator,
        budgetRuntime,
        executionStore,
        executionRuntime,
        executionEvidenceSigner: signer,
      },
    );

    try {
      const session = await login(app);
      const unauthorized = await app.inject({
        method: 'POST',
        url: '/api/v1/projects/project.missing/tasks/task.missing/executions',
        headers: { host },
        payload: {},
      });
      expect(unauthorized.statusCode).toBe(401);

      const projectResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: mutationHeaders(session),
        payload: {
          name: 'Execution API project',
          description: '',
          workspaceRoot: runtimeDirectory,
        },
      });
      const projectId = projectResponse.json().id as string;
      const taskResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks`,
        headers: mutationHeaders(session),
        payload: {
          title: 'Execute HTTP task',
          description: '',
          requiredCapabilities: ['cli.execute'],
          permissionScope: ['workspace.read', 'workspace.write'],
          acceptanceGates: [
            {
              id: 'gate.execution',
              name: 'Execution evidence is verified',
              kind: 'test',
              status: 'pending',
              evidence: null,
            },
          ],
        },
      });
      const taskId = taskResponse.json().id as string;
      let revision = taskResponse.json().revision as number;

      for (const status of ['planned', 'ready']) {
        const response = await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${projectId}/tasks/${taskId}/transition`,
          headers: mutationHeaders(session),
          payload: { status, expectedRevision: revision },
        });
        expect(response.statusCode).toBe(200);
        revision = response.json().revision as number;
      }
      const assignment = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks/${taskId}/assignment`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: revision,
          agentId: agent.id,
          reason: 'Use the callable execution fixture.',
        },
      });
      expect(assignment.statusCode).toBe(200);
      revision = assignment.json().revision as number;

      const execution = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks/${taskId}/executions`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: revision,
          instruction: 'Implement the HTTP execution task.',
          estimatedInputTokens: 100,
          estimatedOutputTokens: 100,
          estimatedCostUsd: null,
          requestedDurationMs: 2_000,
          isRetry: false,
        },
      });
      expect(execution.statusCode).toBe(200);
      expect(execution.json()).toMatchObject({
        status: 'completed',
        agentId: agent.id,
        usage: { trust: 'actual' },
        evidence: {
          algorithm: 'hmac-sha256',
          payload: {
            taskId,
            taskRevision: revision + 2,
          },
        },
      });
      const executionResult = execution.json();
      revision = executionResult.taskRevision as number;

      const history = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/tasks/${taskId}/executions`,
        headers: { host, cookie: session },
      });
      expect(history.json()).toMatchObject({
        executions: [
          {
            id: executionResult.id,
            status: 'completed',
          },
        ],
      });

      const collaboration = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/collaboration`,
        headers: { host, cookie: session },
      });
      expect(collaboration.json()).toMatchObject({
        messages: expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'agent',
            authorAgentId: agent.id,
            messageType: 'collaboration.agent_message',
          }),
        ]),
      });

      const approval = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}/tasks/${taskId}`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: revision,
          completion: 1,
          reviewStatus: 'approved',
          acceptanceGates: [
            {
              id: 'gate.execution',
              name: 'Execution evidence is verified',
              kind: 'test',
              status: 'passed',
              evidence: `execution:${executionResult.id}`,
            },
          ],
        },
      });
      expect(approval.statusCode).toBe(200);
      revision = approval.json().revision as number;

      const invalidEvidence = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}/tasks/${taskId}`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: revision,
          acceptanceGates: [
            {
              id: 'gate.execution',
              name: 'Execution evidence is verified',
              kind: 'test',
              status: 'passed',
              evidence: 'execution:execution.missing',
            },
          ],
        },
      });
      expect(invalidEvidence.statusCode).toBe(409);
      expect(invalidEvidence.json()).toMatchObject({
        error: { code: 'execution_evidence_invalid' },
      });
    } finally {
      await app.close();
      database.close();
    }
  });

  it('returns a typed error when no executor is configured', async () => {
    const app = await createTestApp();
    try {
      const session = await login(app);
      const projectResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: mutationHeaders(session),
        payload: {
          name: 'No executor project',
          description: '',
          workspaceRoot: tmpdir(),
        },
      });
      const projectId = projectResponse.json().id as string;
      const taskResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks`,
        headers: mutationHeaders(session),
        payload: { title: 'No executor task' },
      });
      const taskId = taskResponse.json().id as string;

      const execution = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/tasks/${taskId}/executions`,
        headers: mutationHeaders(session),
        payload: {
          expectedRevision: 0,
          instruction: 'This cannot run.',
        },
      });
      expect(execution.statusCode).toBe(409);
      expect(execution.json()).toMatchObject({
        error: { code: 'assignment_required' },
      });
    } finally {
      await app.close();
    }
  });
});

describe('Budget and resource API', () => {
  it('enforces deterministic limits and reports resource unknowns', async () => {
    const app = await createTestApp();
    try {
      const unauthorized = await app.inject({
        method: 'GET',
        url: '/api/v1/budget',
        headers: { host },
      });
      expect(unauthorized.statusCode).toBe(401);

      const session = await login(app);
      const policy = await app.inject({
        method: 'POST',
        url: '/api/v1/budget/policy',
        headers: mutationHeaders(session),
        payload: {
          mode: 'manual',
          totalTokens: 100,
          inputTokens: null,
          outputTokens: null,
          perCallTokens: 60,
          maxCalls: 2,
          maxRetries: 0,
          maxConcurrency: 1,
          maxDurationMs: 10_000,
          maxCostUsd: null,
          overLimit: 'block',
        },
      });
      expect(policy.statusCode).toBe(200);

      const reserve = await app.inject({
        method: 'POST',
        url: '/api/v1/budget/reservations',
        headers: mutationHeaders(session),
        payload: {
          callId: 'call.fixture',
          estimatedInputTokens: 20,
          estimatedOutputTokens: 10,
          estimatedCostUsd: null,
          requestedDurationMs: 1_000,
          isRetry: false,
        },
      });
      expect(reserve.statusCode).toBe(201);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/budget/reservations/call.fixture/authorize',
            headers: mutationHeaders(session),
            payload: {},
          })
        ).statusCode,
      ).toBe(200);
      const settle = await app.inject({
        method: 'POST',
        url: '/api/v1/budget/reservations/call.fixture/settle',
        headers: mutationHeaders(session),
        payload: {
          trust: 'estimated',
          inputTokens: 18,
          outputTokens: 8,
          costUsd: null,
          durationMs: 500,
        },
      });
      expect(settle.statusCode).toBe(200);

      const overLimit = await app.inject({
        method: 'POST',
        url: '/api/v1/budget/reservations',
        headers: mutationHeaders(session),
        payload: {
          callId: 'call.over',
          estimatedInputTokens: 40,
          estimatedOutputTokens: 21,
          estimatedCostUsd: null,
          requestedDurationMs: 1_000,
          isRetry: false,
        },
      });
      expect(overLimit.statusCode).toBe(409);
      expect(overLimit.json()).toMatchObject({
        error: { code: 'per_call_limit' },
      });

      const budget = await app.inject({
        method: 'GET',
        url: '/api/v1/budget',
        headers: { host, cookie: session },
      });
      expect(budget.statusCode).toBe(200);
      expect(budget.json()).toMatchObject({
        summary: {
          usedActualTokens: 0,
          usedEstimatedTokens: 26,
          calls: 1,
        },
        resources: {
          gpu: {
            available: expect.any(Boolean),
          },
        },
      });
    } finally {
      await app.close();
    }
  });
});

describe('Secure credential API', () => {
  it.runIf(process.platform === 'win32')(
    'stores, lists, and deletes credentials without returning secret values',
    async () => {
      const app = await createTestApp();
      try {
        const session = await login(app);
        const stored = await app.inject({
          method: 'PUT',
          url: '/api/v1/credentials/agent.test',
          headers: mutationHeaders(session),
          payload: { value: 'local-secret' },
        });
        expect(stored.statusCode).toBe(204);

        const list = await app.inject({
          method: 'GET',
          url: '/api/v1/credentials',
          headers: { host, cookie: session },
        });
        expect(list.json()).toEqual({ keys: ['agent.test'] });
        expect(list.body).not.toContain('local-secret');

        const deleted = await app.inject({
          method: 'DELETE',
          url: '/api/v1/credentials/agent.test',
          headers: mutationHeaders(session),
          payload: {},
        });
        expect(deleted.statusCode).toBe(204);

        const reserved = await app.inject({
          method: 'PUT',
          url: '/api/v1/credentials/madh.internal.execution-evidence',
          headers: mutationHeaders(session),
          payload: { value: 'must-not-overwrite-internal-key' },
        });
        expect(reserved.statusCode).toBe(403);
        expect(reserved.json()).toMatchObject({
          error: { code: 'reserved_credential_key' },
        });
      } finally {
        await app.close();
      }
    },
  );
});
