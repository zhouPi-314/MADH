import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createBudgetRuntime } from '../budget/runtime.js';
import { openDatabase } from '../persistence/database.js';
import {
  BUILTIN_PLUGIN_CATALOG,
  createBuiltinPluginCatalog,
  renderMarkdownReport,
} from './builtin.js';
import {
  PluginManagerError,
  createPluginManager,
} from './manager.js';

const temporaryDirectories: string[] = [];
const at = '2026-11-29T09:00:00.000Z';

async function createFixture(catalog = createBuiltinPluginCatalog()) {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-plugins-'));
  temporaryDirectories.push(directory);
  const database = openDatabase(directory);
  const budgetRuntime = createBudgetRuntime();
  const events: Array<{ eventType: string; payload: unknown }> = [];
  const manager = createPluginManager({
    database,
    pluginRoot: path.join(directory, 'plugins'),
    catalog,
    budgetRuntime,
    appendEvent: (event) => events.push(event),
    now: () => new Date(at),
    idFactory: () => 'plugin-call.one',
  });

  return {
    directory,
    database,
    manager,
    budgetRuntime,
    events,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('PluginManager', () => {
  it('keeps the shipped example manifest aligned with the built-in catalog', async () => {
    const shipped = JSON.parse(
      await readFile(
        new URL(
          '../../../../plugins/examples/markdown-report/manifest.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );

    expect(shipped).toEqual(BUILTIN_PLUGIN_CATALOG[0]!.manifest);
  });

  it('installs, configures, enables, and invokes the safe built-in plugin', async () => {
    const fixture = await createFixture();
    const pluginId = BUILTIN_PLUGIN_CATALOG[0]!.manifest.id;

    expect(fixture.manager.listCatalog()).toMatchObject([
      {
        manifest: { id: pluginId },
        installed: null,
        available: true,
      },
    ]);

    const installed = await fixture.manager.install(pluginId);
    expect(installed.status).toBe('installed');
    expect(installed.packageDigest).toMatch(/^[a-f0-9]{64}$/u);
    await expect(
      access(path.join(installed.installPath, 'manifest.json')),
    ).resolves.toBeUndefined();

    const configured = fixture.manager.grantPermissions(pluginId, [
      'report.content',
    ]);
    expect(configured.status).toBe('configured');
    expect(fixture.manager.enable(pluginId).status).toBe('enabled');

    const result = await fixture.manager.invoke(pluginId, {
      operation: 'render_markdown',
      title: 'Release report',
      summary: 'Verified local output.',
      sections: [
        {
          heading: 'Testing',
          content: 'All checks passed.',
        },
      ],
      estimatedInputTokens: 100,
      estimatedOutputTokens: 100,
      requestedDurationMs: 1_000,
    });

    expect(result).toMatchObject({
      pluginId,
      operation: 'render_markdown',
      usageTrust: 'estimated',
    });
    expect(result.output).toContain('# Release report');
    expect(result.output).toContain('## Testing');
    expect(fixture.budgetRuntime.summary()).toMatchObject({
      calls: 1,
      activeCalls: 0,
    });
    expect(fixture.events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'plugin.installed',
        'plugin.permissions_updated',
        'plugin.enabled',
        'plugin.invocation_started',
        'plugin.invocation_completed',
      ]),
    );
    fixture.manager.close();
  });

  it('refuses invocation before permissions and enablement', async () => {
    const fixture = await createFixture();
    const pluginId = BUILTIN_PLUGIN_CATALOG[0]!.manifest.id;
    await fixture.manager.install(pluginId);

    await expect(
      fixture.manager.invoke(pluginId, {
        operation: 'render_markdown',
        title: 'Blocked',
        summary: '',
        sections: [],
        estimatedInputTokens: 100,
        estimatedOutputTokens: 100,
        requestedDurationMs: 1_000,
      }),
    ).rejects.toMatchObject<Partial<PluginManagerError>>({
      code: 'plugin_not_enabled',
    });
    expect(fixture.budgetRuntime.summary().calls).toBe(0);
    fixture.manager.close();
  });

  it('preserves plugin data when uninstalling', async () => {
    const fixture = await createFixture();
    const pluginId = BUILTIN_PLUGIN_CATALOG[0]!.manifest.id;
    const installed = await fixture.manager.install(pluginId);
    const dataPath = fixture.manager.dataPath(pluginId);
    await expect(access(dataPath)).resolves.toBeUndefined();

    await fixture.manager.uninstall(pluginId);
    expect(fixture.manager.get(pluginId)).toBeNull();
    await expect(access(installed.installPath)).rejects.toThrow();
    await expect(access(dataPath)).resolves.toBeUndefined();
    fixture.manager.close();
  });

  it('marks and installs a newer trusted catalog version while preserving permissions', async () => {
    const fixture = await createFixture();
    const pluginId = BUILTIN_PLUGIN_CATALOG[0]!.manifest.id;
    await fixture.manager.install(pluginId);
    fixture.manager.grantPermissions(pluginId, ['report.content']);

    const current = createBuiltinPluginCatalog();
    const newer = current.map((item) => ({
      ...item,
      manifest: {
        ...item.manifest,
        version: '1.1.0',
      },
      packageDigest: renderMarkdownReport.digest({
        ...item.manifest,
        version: '1.1.0',
      }),
    }));
    const second = createPluginManager({
      database: fixture.database,
      pluginRoot: path.join(fixture.directory, 'plugins'),
      catalog: newer,
      budgetRuntime: fixture.budgetRuntime,
      appendEvent: () => undefined,
      now: () => new Date(at),
    });

    expect(second.get(pluginId)).toMatchObject({
      status: 'update_available',
    });
    const updated = await second.update(pluginId);
    expect(updated).toMatchObject({
      status: 'configured',
      manifest: { version: '1.1.0' },
      grantedPermissions: ['report.content'],
    });
    second.close();
  });

  it('imports a local declarative manifest without loading executable code', async () => {
    const fixture = await createFixture();
    const imported = await fixture.manager.importManifest({
      ...BUILTIN_PLUGIN_CATALOG[0]!.manifest,
      id: 'plugin.local-report',
      name: 'Local imported report',
      source: 'local',
    });

    expect(imported).toMatchObject({
      manifest: {
        id: 'plugin.local-report',
        source: 'local',
      },
      status: 'installed',
    });
    expect(
      fixture.manager.listCatalog().some(
        (item) => item.manifest.id === 'plugin.local-report',
      ),
    ).toBe(true);
    fixture.manager.close();
  });

  it('rejects imported permissions unsupported by the declarative handler', async () => {
    const fixture = await createFixture();

    await expect(
      fixture.manager.importManifest({
        ...BUILTIN_PLUGIN_CATALOG[0]!.manifest,
        id: 'plugin.local-network',
        name: 'Unsafe imported report',
        source: 'local',
        permissions: ['report.content', 'network'],
      }),
    ).rejects.toMatchObject<Partial<PluginManagerError>>({
      code: 'plugin_permission_invalid',
    });
    fixture.manager.close();
  });
});
