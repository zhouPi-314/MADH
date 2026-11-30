import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createProcessAgentExecutor } from './adapters.js';

const executable = process.execPath;
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
);
const sandboxRunnerPath = path.join(
  repositoryRoot,
  'artifacts',
  'sandbox',
  'MadhSandboxRunner.exe',
);

describe('ProcessAgentExecutor', () => {
  it('sends the instruction through stdin and captures bounded output', async () => {
    const executor = createProcessAgentExecutor({
      agentId: 'agent.fixture',
      adapterId: 'adapter.fixture',
      executablePath: executable,
      args: [
        '-e',
        "let text='';process.stdin.on('data',c=>text+=c);process.stdin.on('end',()=>console.log('handled:'+text.trim()))",
      ],
      credentialEnvironment: {},
      credentials: {
        async get() {
          return null;
        },
      },
      sandboxRunnerPath,
      timeoutMs: 2_000,
    });

    const result = await executor.execute(
      {
        executionId: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'adapter.fixture',
        workspaceRoot: process.cwd(),
        sandbox: {
          workspaceAccess: 'read',
          filesystemAccess: 'none',
          network: 'deny',
        },
        instruction: 'fixed probe',
        signal: new AbortController().signal,
      },
      new AbortController().signal,
    );

    expect(result.summary).toBe('handled:fixed probe');
    expect(result.usage).toMatchObject({
      trust: 'unavailable',
      inputTokens: null,
      outputTokens: null,
    });
  });

  it('injects named credential values into the child environment', async () => {
    const executor = createProcessAgentExecutor({
      agentId: 'agent.fixture',
      adapterId: 'adapter.fixture',
      executablePath: executable,
      args: [
        '-e',
        "process.stdin.resume();process.stdin.on('end',()=>console.log(process.env.FIXTURE_TOKEN))",
      ],
      credentialEnvironment: {
        FIXTURE_TOKEN: 'fixture.secret',
      },
      credentials: {
        async get(key) {
          return key === 'fixture.secret' ? 'local-only-token' : null;
        },
      },
      sandboxRunnerPath,
      timeoutMs: 2_000,
    });

    const result = await executor.execute(
      {
        executionId: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'adapter.fixture',
        workspaceRoot: process.cwd(),
        sandbox: {
          workspaceAccess: 'read',
          filesystemAccess: 'none',
          network: 'deny',
        },
        instruction: '',
        signal: new AbortController().signal,
      },
      new AbortController().signal,
    );

    expect(result.summary).toBe('local-only-token');
  });

  it('passes descriptor-declared non-secret environment values to the Agent', async () => {
    const executor = createProcessAgentExecutor({
      agentId: 'agent.fixture',
      adapterId: 'adapter.fixture',
      executablePath: executable,
      args: [
        '-e',
        "process.stdin.resume();process.stdin.on('end',()=>console.log(process.env.FIXTURE_HOME))",
      ],
      environment: {
        FIXTURE_HOME: 'D:\\fixture-home',
      },
      credentialEnvironment: {},
      credentials: {
        async get() {
          return null;
        },
      },
      sandboxRunnerPath,
      timeoutMs: 2_000,
    });

    const result = await executor.execute(
      {
        executionId: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'adapter.fixture',
        workspaceRoot: process.cwd(),
        sandbox: {
          workspaceAccess: 'read',
          filesystemAccess: 'none',
          network: 'deny',
        },
        instruction: '',
        signal: new AbortController().signal,
      },
      new AbortController().signal,
    );

    expect(result.summary).toBe('D:\\fixture-home');
  });

  it('runs a native-sandbox Agent directly with capability-derived flags', async () => {
    const executor = createProcessAgentExecutor({
      agentId: 'agent.fixture',
      adapterId: 'adapter.fixture',
      executablePath: executable,
      args: [
        '-e',
        'console.log(JSON.stringify(process.argv.slice(1)))',
        '--',
      ],
      nativeSandboxStrategy: 'codex-cli',
      credentialEnvironment: {},
      credentials: {
        async get() {
          return null;
        },
      },
      sandboxRunnerPath,
      timeoutMs: 2_000,
    });

    const result = await executor.execute(
      {
        executionId: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'adapter.fixture',
        workspaceRoot: process.cwd(),
        sandbox: {
          workspaceAccess: 'write',
          filesystemAccess: 'read',
          network: 'allow',
        },
        instruction: '',
        signal: new AbortController().signal,
      },
      new AbortController().signal,
    );

    expect(JSON.parse(result.summary)).toEqual([
      '--sandbox',
      'workspace-write',
      '-c',
      'windows.sandbox="unelevated"',
      '-c',
      'sandbox_workspace_write.network_access=true',
    ]);
  });

  it('does not leak MADH control variables into the Agent environment', async () => {
    const previousToken = process.env.MADH_BOOTSTRAP_TOKEN;
    const previousElectron = process.env.ELECTRON_RUN_AS_NODE;
    process.env.MADH_BOOTSTRAP_TOKEN = 'internal-bootstrap-token';
    process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      const executor = createProcessAgentExecutor({
        agentId: 'agent.fixture',
        adapterId: 'adapter.fixture',
        executablePath: executable,
        args: [
          '-e',
          "process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({bootstrap:process.env.MADH_BOOTSTRAP_TOKEN??null,electron:process.env.ELECTRON_RUN_AS_NODE??null})))",
        ],
        credentialEnvironment: {},
        credentials: {
          async get() {
            return null;
          },
        },
        sandboxRunnerPath,
        timeoutMs: 2_000,
      });

      const result = await executor.execute(
        {
          executionId: 'execution.one',
          projectId: 'project.madh',
          taskId: 'task.one',
          agentId: 'agent.fixture',
          adapterId: 'adapter.fixture',
          workspaceRoot: process.cwd(),
          sandbox: {
            workspaceAccess: 'read',
            filesystemAccess: 'none',
            network: 'deny',
          },
          instruction: '',
          signal: new AbortController().signal,
        },
        new AbortController().signal,
      );

      expect(JSON.parse(result.summary)).toEqual({
        bootstrap: null,
        electron: null,
      });
    } finally {
      if (previousToken === undefined) {
        delete process.env.MADH_BOOTSTRAP_TOKEN;
      } else {
        process.env.MADH_BOOTSTRAP_TOKEN = previousToken;
      }
      if (previousElectron === undefined) {
        delete process.env.ELECTRON_RUN_AS_NODE;
      } else {
        process.env.ELECTRON_RUN_AS_NODE = previousElectron;
      }
    }
  });

  it('kills an owned child when the execution is aborted', async () => {
    const executor = createProcessAgentExecutor({
      agentId: 'agent.fixture',
      adapterId: 'adapter.fixture',
      executablePath: executable,
      args: ['-e', 'setInterval(()=>{},1000)'],
      credentialEnvironment: {},
      credentials: {
        async get() {
          return null;
        },
      },
      sandboxRunnerPath,
      timeoutMs: 5_000,
    });
    const controller = new AbortController();
    const running = executor.execute(
      {
        executionId: 'execution.one',
        projectId: 'project.madh',
        taskId: 'task.one',
        agentId: 'agent.fixture',
        adapterId: 'adapter.fixture',
        workspaceRoot: process.cwd(),
        sandbox: {
          workspaceAccess: 'read',
          filesystemAccess: 'none',
          network: 'deny',
        },
        instruction: 'Wait forever',
        signal: controller.signal,
      },
      controller.signal,
    );
    setTimeout(() => controller.abort('test cancellation'), 20);

    await expect(running).rejects.toThrow(/abort|cancel/i);
  });

  it('rejects a descriptor cwd that escapes the project workspace', async () => {
    const executor = createProcessAgentExecutor({
      agentId: 'agent.fixture',
      adapterId: 'adapter.fixture',
      executablePath: executable,
      args: ['-e', "console.log('should not run')"],
      credentialEnvironment: {},
      credentials: {
        async get() {
          return null;
        },
      },
      sandboxRunnerPath,
      cwd: '..',
      timeoutMs: 2_000,
    });

    await expect(
      executor.execute(
        {
          executionId: 'execution.one',
          projectId: 'project.madh',
          taskId: 'task.one',
          agentId: 'agent.fixture',
          adapterId: 'adapter.fixture',
          workspaceRoot: path.join(process.cwd(), 'workspace'),
          sandbox: {
            workspaceAccess: 'read',
            filesystemAccess: 'none',
            network: 'deny',
          },
          instruction: 'Do not escape.',
          signal: new AbortController().signal,
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'workspace_escape' });
  });
});
