import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  discoverAgent,
  type AgentDescriptor,
} from './discovery.js';

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-discovery-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

function cliDescriptor(
  index: number,
  executablePath: string,
  scriptPath: string,
  extra: Partial<AgentDescriptor> = {},
): AgentDescriptor {
  return {
    id: `agent.test-${index}`,
    displayName: `Test Agent ${index}`,
    provider: 'Test',
    kind: 'cli',
    adapterId: 'cli-process',
    executablePath,
    versionArgs: [scriptPath, '--version'],
    versionPattern: '^(\\d+\\.\\d+\\.\\d+)$',
    authStatus: 'unknown',
    costClass: 'unknown',
    timeoutMs: 1_000,
    ...extra,
  };
}

describe('discoverAgent', () => {
  it('proves an executable through a real version process', async () => {
    const directory = await temporaryDirectory();
    const script = path.join(directory, 'version.mjs');
    await writeFile(script, "console.log('1.2.3');\n");

    const result = await discoverAgent(
      cliDescriptor(1, process.execPath, script),
    );

    expect(result.verificationLevel).toBe('executable');
    expect(result.version).toBe('1.2.3');
    expect(result.evidence.map((item) => item.kind)).toEqual([
      'file',
      'process',
    ]);
  });

  it('keeps a missing candidate at discovered and offline', async () => {
    const directory = await temporaryDirectory();
    const result = await discoverAgent(
      cliDescriptor(
        2,
        path.join(directory, 'missing.exe'),
        '--version',
      ),
    );

    expect(result.verificationLevel).toBe('discovered');
    expect(result.health).toBe('offline');
    expect(result.version).toBeNull();
  });

  it('times out an unresponsive probe without escaping executable level', async () => {
    const directory = await temporaryDirectory();
    const script = path.join(directory, 'hang.mjs');
    await writeFile(script, 'setInterval(() => {}, 1000);\n');

    const result = await discoverAgent(
      cliDescriptor(3, process.execPath, script, {
        timeoutMs: 100,
      }),
    );

    expect(result.verificationLevel).toBe('discovered');
    expect(result.health).toBe('degraded');
  });

  it('inspects desktop metadata without launching the application', async () => {
    const result = await discoverAgent({
      id: 'agent.desktop-test',
      displayName: 'Desktop Test',
      provider: 'Test',
      kind: 'desktop',
      adapterId: 'desktop-file',
      executablePath: process.execPath,
      authStatus: 'unknown',
      costClass: 'unknown',
      timeoutMs: 1_000,
    });

    expect(result.verificationLevel).toBe('discovered');
    expect(result.installLocation).toBe(process.execPath);
    expect(result.health).toBe('unknown');
  });

  it('checks an MCP/API endpoint without claiming callable status', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"status":"ok"}');
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('test server did not bind');
      }
      const result = await discoverAgent({
        id: 'agent.mcp-test',
        displayName: 'MCP Test',
        provider: 'Test',
        kind: 'mcp',
        adapterId: 'mcp-http',
        endpoint: `http://127.0.0.1:${address.port}/health`,
        authStatus: 'unknown',
        costClass: 'unknown',
        timeoutMs: 1_000,
      });

      expect(result.verificationLevel).toBe('discovered');
      expect(result.health).toBe('healthy');
      expect(result.evidence.some((item) => item.kind === 'network')).toBe(
        true,
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
