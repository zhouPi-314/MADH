import {
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';

export interface ReadyMessage {
  type: 'ready';
  service: 'madh-core';
  port: number;
  schemaVersion: '1.0';
}

export interface ServiceSupervisorOptions {
  executablePath: string;
  serviceEntryPath: string;
  dataDirectory: string;
  uiDirectory: string;
  bootstrapToken: string;
  sandboxRunnerPath: string;
  startupTimeoutMs?: number;
  electronRunAsNode?: boolean;
}

export type ServiceStartupErrorCode =
  | 'invalid_ready_message'
  | 'spawn_failed'
  | 'startup_timeout'
  | 'process_exited';

export class ServiceStartupError extends Error {
  constructor(
    readonly code: ServiceStartupErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceStartupError';
  }
}

function ownEnvironment(
  options: ServiceSupervisorOptions,
  parentPid: number,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};

  for (const name of [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'LOCALAPPDATA',
  ]) {
    const value = process.env[name];
    if (value !== undefined) {
      environment[name] = value;
    }
  }

  environment.MADH_DATA_DIR = options.dataDirectory;
  environment.MADH_UI_DIR = options.uiDirectory;
  environment.MADH_BOOTSTRAP_TOKEN = options.bootstrapToken;
  environment.MADH_SANDBOX_RUNNER = options.sandboxRunnerPath;
  environment.MADH_PARENT_PID = String(parentPid);
  environment.MADH_PORT = '0';

  if (options.electronRunAsNode) {
    environment.ELECTRON_RUN_AS_NODE = '1';
  }

  return environment;
}

function parseReadyMessage(line: string): ReadyMessage {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new ServiceStartupError(
      'invalid_ready_message',
      'service emitted malformed startup output',
    );
  }

  if (
    typeof value !== 'object' ||
    value === null ||
    !('type' in value) ||
    value.type !== 'ready' ||
    !('service' in value) ||
    value.service !== 'madh-core' ||
    !('port' in value) ||
    typeof value.port !== 'number' ||
    !Number.isInteger(value.port) ||
    value.port < 1 ||
    value.port > 65_535 ||
    !('schemaVersion' in value) ||
    value.schemaVersion !== '1.0'
  ) {
    throw new ServiceStartupError(
      'invalid_ready_message',
      'service emitted an invalid ready message',
    );
  }

  return value as ReadyMessage;
}

function waitForExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref();

    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}

export class ServiceSupervisor {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readyMessage: ReadyMessage | null = null;

  constructor(private readonly options: ServiceSupervisorOptions) {}

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  get ready(): ReadyMessage | null {
    return this.readyMessage;
  }

  get baseUrl(): string {
    if (!this.readyMessage) {
      throw new Error('service is not ready');
    }
    return `http://127.0.0.1:${this.readyMessage.port}`;
  }

  get bootstrapUrl(): string {
    return `${this.baseUrl}/bootstrap?token=${encodeURIComponent(
      this.options.bootstrapToken,
    )}`;
  }

  async start(): Promise<ReadyMessage> {
    if (this.child) {
      throw new Error('service supervisor is already started');
    }

    const child = spawn(
      this.options.executablePath,
      [this.options.serviceEntryPath],
      {
        env: ownEnvironment(this.options, process.pid),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.child = child;
    this.readyMessage = null;

    return new Promise<ReadyMessage>((resolve, reject) => {
      let stdoutBuffer = '';
      let stderrBuffer = '';
      let settled = false;

      const cleanupListeners = () => {
        clearTimeout(timeout);
        child.stdout.off('data', onStdout);
        child.off('error', onError);
        child.off('exit', onExit);
      };

      const fail = (error: ServiceStartupError) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupListeners();
        if (this.child === child) {
          this.child = null;
          this.readyMessage = null;
        }
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
        }
        reject(error);
      };

      const onStdout = (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8');
        const newlineIndex = stdoutBuffer.indexOf('\n');
        if (newlineIndex === -1) {
          return;
        }

        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        try {
          const ready = parseReadyMessage(line);
          if (settled) {
            return;
          }
          settled = true;
          this.readyMessage = ready;
          cleanupListeners();
          resolve(ready);
        } catch (error) {
          fail(
            error instanceof ServiceStartupError
              ? error
              : new ServiceStartupError(
                  'invalid_ready_message',
                  'service emitted malformed startup output',
                ),
          );
        }
      };

      const onExit = (code: number | null, signal: string | null) => {
        fail(
          new ServiceStartupError(
            'process_exited',
            `service exited before ready (code=${String(
              code,
            )}, signal=${String(signal)}): ${stderrBuffer.trim()}`,
          ),
        );
      };

      const onError = (error: Error) => {
        fail(
          new ServiceStartupError(
            'spawn_failed',
            `service process could not start: ${error.message}`,
          ),
        );
      };

      const timeout = setTimeout(() => {
        fail(
          new ServiceStartupError(
            'startup_timeout',
            'service did not become ready before timeout',
          ),
        );
      }, this.options.startupTimeoutMs ?? 10_000);
      timeout.unref();

      child.stdout.on('data', onStdout);
      child.once('error', onError);
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuffer = `${stderrBuffer}${chunk.toString('utf8')}`.slice(-4_096);
      });
      child.once('exit', onExit);
      child.stdin.end();
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }

    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      if (!(await waitForExit(child, 2_000))) {
        child.kill('SIGKILL');
        await waitForExit(child, 2_000);
      }
    }

    this.child = null;
    this.readyMessage = null;
  }
}
