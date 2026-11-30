import type { FastifyInstance } from 'fastify';

import { buildApp, type ServiceConfig } from './http/app.js';
import { applyPendingRestore } from './backup/service.js';

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing required environment variable ${name}`);
  }
  return value;
}

function loadConfig(): ServiceConfig {
  const portText = process.env.MADH_PORT ?? '0';
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error('MADH_PORT must be an integer between 0 and 65535');
  }

  const parentPidText = process.env.MADH_PARENT_PID;
  const parentPid =
    parentPidText === undefined ? null : Number.parseInt(parentPidText, 10);
  if (
    parentPid !== null &&
    (!Number.isInteger(parentPid) || parentPid < 1)
  ) {
    throw new Error('MADH_PARENT_PID must be a positive integer');
  }

  return {
    host: '127.0.0.1',
    port,
    dataDirectory: requiredEnvironment('MADH_DATA_DIR'),
    uiDirectory: requiredEnvironment('MADH_UI_DIR'),
    bootstrapToken: requiredEnvironment('MADH_BOOTSTRAP_TOKEN'),
    parentPid,
  };
}

async function run(): Promise<void> {
  const config = loadConfig();
  await applyPendingRestore(config.dataDirectory);
  let app: FastifyInstance | undefined;
  let shuttingDown = false;

  const shutdown = async () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (app) {
      await app.close();
    }
  };

  app = await buildApp(config, {
    requestShutdown: () => {
      void shutdown();
    },
  });

  const address = await app.listen({
    host: config.host,
    port: config.port,
  });
  const actualPort = new URL(address).port;

  process.stdout.write(
    `${JSON.stringify({
      type: 'ready',
      service: 'madh-core',
      port: Number(actualPort),
      schemaVersion: '1.0',
    })}\n`,
  );

  if (config.parentPid !== null) {
    const parentMonitor = setInterval(() => {
      try {
        process.kill(config.parentPid as number, 0);
      } catch {
        clearInterval(parentMonitor);
        void shutdown();
      }
    }, 1_000);
    parentMonitor.unref();
  }

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'unknown error';
  process.stderr.write(`madh-core startup failed: ${message}\n`);
  process.exitCode = 1;
});
