import { createHash, randomUUID } from 'node:crypto';
import {
  access,
  mkdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import {
  PluginInstallationSchema,
  PluginInvokeResultSchema,
  PluginManifestSchema,
  type PluginCatalogItem,
  type PluginInstallation,
  type PluginInvokeRequest,
  type PluginInvokeResult,
  type PluginManifest,
  type PluginPermission,
} from '@madh/contracts';

import { BudgetError } from '../budget/controller.js';
import type { BudgetRuntime } from '../budget/runtime.js';
import type { DatabaseHandle } from '../persistence/database.js';
import { migrate } from '../persistence/migrations.js';
import {
  pluginDigest,
  renderMarkdownReport,
} from './builtin.js';

interface PluginRow {
  manifest_json: string;
  status: PluginInstallation['status'];
  package_digest: string;
  install_path: string;
  granted_permissions_json: string;
  installed_at: string;
  updated_at: string;
}

export interface PluginCatalogEntry {
  manifest: PluginManifest;
  packageDigest: string;
}

export interface PluginEvent {
  eventType: string;
  payload: Record<string, unknown>;
  severity: 'info' | 'warning' | 'error';
}

export type PluginManagerErrorCode =
  | 'plugin_not_found'
  | 'plugin_already_installed'
  | 'plugin_not_installed'
  | 'plugin_permission_invalid'
  | 'plugin_not_configured'
  | 'plugin_not_enabled'
  | 'plugin_dependency_missing'
  | 'plugin_conflict'
  | 'plugin_update_unavailable'
  | 'plugin_catalog_integrity'
  | 'plugin_handler_unsupported'
  | 'plugin_output_too_large';

export class PluginManagerError extends Error {
  constructor(
    public readonly code: PluginManagerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PluginManagerError';
  }
}

export interface PluginManagerOptions {
  database: DatabaseHandle;
  pluginRoot: string;
  catalog: PluginCatalogEntry[];
  budgetRuntime: BudgetRuntime;
  appendEvent: (event: PluginEvent) => void;
  now?: () => Date;
  idFactory?: () => string;
}

export interface PluginManager {
  listCatalog(): PluginCatalogItem[];
  listInstalled(): PluginInstallation[];
  get(pluginId: string): PluginInstallation | null;
  install(pluginId: string): Promise<PluginInstallation>;
  importManifest(manifest: PluginManifest): Promise<PluginInstallation>;
  grantPermissions(
    pluginId: string,
    permissions: PluginPermission[],
  ): PluginInstallation;
  enable(pluginId: string): PluginInstallation;
  disable(pluginId: string): PluginInstallation;
  update(pluginId: string): Promise<PluginInstallation>;
  uninstall(pluginId: string): Promise<void>;
  invoke(
    pluginId: string,
    request: PluginInvokeRequest,
  ): Promise<PluginInvokeResult>;
  dataPath(pluginId: string): string;
  close(): void;
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string) =>
    value
      .split('-')[0]!
      .split('.')
      .map((part) => Number(part));
  const leftParts = parse(left);
  const rightParts = parse(right);
  for (let index = 0; index < 3; index += 1) {
    const difference =
      (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

function assertInside(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  if (
    resolved !== resolvedRoot &&
    !resolved.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new Error('Plugin path escaped the configured plugin root');
  }
  return resolved;
}

export function createPluginManager(
  options: PluginManagerOptions,
): PluginManager {
  migrate(options.database);
  const now = options.now ?? (() => new Date());
  const idFactory = options.idFactory ?? randomUUID;
  const root = path.resolve(options.pluginRoot);
  const catalog = new Map<string, PluginCatalogEntry>();
  for (const item of options.catalog) {
    const digest = pluginDigest(item.manifest);
    if (digest !== item.packageDigest) {
      throw new PluginManagerError(
        'plugin_catalog_integrity',
        `Catalog integrity mismatch for ${item.manifest.id}`,
      );
    }
    catalog.set(item.manifest.id, item);
  }

  const parseRow = (
    row: PluginRow,
    catalogEntry = catalog.get(
      (
        JSON.parse(row.manifest_json) as {
          id: string;
        }
      ).id,
    ),
  ): PluginInstallation => {
    const stored = PluginInstallationSchema.parse({
      manifest: JSON.parse(row.manifest_json),
      status: row.status,
      packageDigest: row.package_digest,
      installPath: row.install_path,
      grantedPermissions: JSON.parse(row.granted_permissions_json),
      installedAt: row.installed_at,
      updatedAt: row.updated_at,
    });
    if (
      catalogEntry &&
      compareVersions(
        catalogEntry.manifest.version,
        stored.manifest.version,
      ) > 0
    ) {
      return PluginInstallationSchema.parse({
        ...stored,
        status: 'update_available',
      });
    }
    return stored;
  };

  const get = (pluginId: string): PluginInstallation | null => {
    const row = options.database
      .prepare('SELECT * FROM plugin_installations WHERE id = ?')
      .get(pluginId) as PluginRow | undefined;
    return row ? parseRow(row) : null;
  };

  const save = (record: PluginInstallation): PluginInstallation => {
    const parsed = PluginInstallationSchema.parse(record);
    options.database
      .prepare(
        `INSERT INTO plugin_installations (
           id, version, manifest_json, status, package_digest,
           install_path, granted_permissions_json, installed_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           version = excluded.version,
           manifest_json = excluded.manifest_json,
           status = excluded.status,
           package_digest = excluded.package_digest,
           install_path = excluded.install_path,
           granted_permissions_json = excluded.granted_permissions_json,
           installed_at = excluded.installed_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        parsed.manifest.id,
        parsed.manifest.version,
        JSON.stringify(parsed.manifest),
        parsed.status,
        parsed.packageDigest,
        parsed.installPath,
        JSON.stringify(parsed.grantedPermissions),
        parsed.installedAt,
        parsed.updatedAt,
      );
    return get(parsed.manifest.id) ?? parsed;
  };

  const emit = (
    eventType: string,
    pluginId: string,
    payload: Record<string, unknown>,
    severity: 'info' | 'warning' | 'error' = 'info',
  ) => options.appendEvent({ eventType, payload: { pluginId, ...payload }, severity });

  const dataPath = (pluginId: string) =>
    assertInside(root, path.join(root, 'data', pluginId));

  const writePackage = async (
    manifest: PluginManifest,
  ): Promise<string> => {
    const target = assertInside(
      root,
      path.join(root, manifest.id, manifest.version),
    );
    try {
      await access(target);
      throw new PluginManagerError(
        'plugin_already_installed',
        `Plugin files already exist at ${target}`,
      );
    } catch (error) {
      if (
        error instanceof PluginManagerError
      ) {
        throw error;
      }
    }
    const staging = assertInside(
      root,
      path.join(root, '.staging', `${manifest.id}-${idFactory()}`),
    );
    await mkdir(staging, { recursive: true });
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(
      path.join(staging, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    );
    try {
      await rename(staging, target);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
    await mkdir(dataPath(manifest.id), { recursive: true });
    return target;
  };

  return {
    listCatalog() {
      return [...catalog.values()]
        .map((item) => ({
          manifest: item.manifest,
          packageDigest: item.packageDigest,
          installed: get(item.manifest.id),
          available:
            item.manifest.supportedPlatforms.includes(
              process.platform as 'win32' | 'darwin' | 'linux',
            ) &&
            compareVersions(
              item.manifest.compatibility.minCoreVersion,
              '0.1.0',
            ) <= 0,
        }))
        .sort((left, right) =>
          left.manifest.name.localeCompare(right.manifest.name),
        );
    },

    listInstalled() {
      return (
        options.database
          .prepare(
            'SELECT * FROM plugin_installations ORDER BY updated_at DESC, id',
          )
          .all() as PluginRow[]
      ).map((row) => parseRow(row));
    },

    get,

    async install(pluginId) {
      const item = catalog.get(pluginId);
      if (!item) {
        throw new PluginManagerError(
          'plugin_not_found',
          `Plugin is not in the trusted catalog: ${pluginId}`,
        );
      }
      if (get(pluginId)) {
        throw new PluginManagerError(
          'plugin_already_installed',
          `Plugin is already installed: ${pluginId}`,
        );
      }
      const installPath = await writePackage(item.manifest);
      const timestamp = now().toISOString();
      const record = save({
        manifest: item.manifest,
        status: 'installed',
        packageDigest: item.packageDigest,
        installPath,
        grantedPermissions: [],
        installedAt: timestamp,
        updatedAt: timestamp,
      });
      emit('plugin.installed', pluginId, {
        version: item.manifest.version,
        packageDigest: item.packageDigest,
      });
      return record;
    },

    async importManifest(input) {
      const manifest = PluginManifestSchema.parse(input);
      if (manifest.source !== 'local') {
        throw new PluginManagerError(
          'plugin_catalog_integrity',
          'Imported manifests must declare source "local"',
        );
      }
      if (
        manifest.permissions.some(
          (permission) => permission !== 'report.content',
        )
      ) {
        throw new PluginManagerError(
          'plugin_permission_invalid',
          'The declarative runtime supports only report.content',
        );
      }
      if (catalog.has(manifest.id) || get(manifest.id)) {
        throw new PluginManagerError(
          'plugin_already_installed',
          `Plugin ID is already known: ${manifest.id}`,
        );
      }
      const entry = {
        manifest,
        packageDigest: pluginDigest(manifest),
      };
      catalog.set(manifest.id, entry);
      try {
        const installed = await this.install(manifest.id);
        emit('plugin.imported', manifest.id, {
          source: manifest.source,
          version: manifest.version,
          packageDigest: entry.packageDigest,
        });
        return installed;
      } catch (error) {
        catalog.delete(manifest.id);
        throw error;
      }
    },

    grantPermissions(pluginId, permissions) {
      const current = get(pluginId);
      if (!current || current.status === 'update_available') {
        throw new PluginManagerError(
          current ? 'plugin_update_unavailable' : 'plugin_not_installed',
          current
            ? 'Plugin must be updated before changing permissions'
            : `Plugin is not installed: ${pluginId}`,
        );
      }
      if (
        new Set(permissions).size !== permissions.length ||
        permissions.some(
          (permission) =>
            !current.manifest.permissions.includes(permission),
        )
      ) {
        throw new PluginManagerError(
          'plugin_permission_invalid',
          'Granted permissions must be a unique subset of manifest permissions',
        );
      }
      const allGranted = current.manifest.permissions.every((permission) =>
        permissions.includes(permission),
      );
      const updated = save({
        ...current,
        status: allGranted ? 'configured' : 'installed',
        grantedPermissions: permissions,
        updatedAt: now().toISOString(),
      });
      emit('plugin.permissions_updated', pluginId, {
        permissions,
      });
      return updated;
    },

    enable(pluginId) {
      const current = get(pluginId);
      if (!current) {
        throw new PluginManagerError(
          'plugin_not_installed',
          `Plugin is not installed: ${pluginId}`,
        );
      }
      if (current.status === 'update_available') {
        throw new PluginManagerError(
          'plugin_update_unavailable',
          'Plugin must be updated before it can be enabled',
        );
      }
      if (
        current.status !== 'configured' &&
        current.status !== 'disabled'
      ) {
        throw new PluginManagerError(
          'plugin_not_configured',
          'Plugin permissions must be configured before enablement',
        );
      }
      for (const dependency of current.manifest.dependencies) {
        const installed = get(dependency.pluginId);
        if (!installed || installed.status !== 'enabled') {
          throw new PluginManagerError(
            'plugin_dependency_missing',
            `Plugin dependency is not enabled: ${dependency.pluginId}`,
          );
        }
      }
      for (const conflictId of current.manifest.conflicts) {
        if (get(conflictId)) {
          throw new PluginManagerError(
            'plugin_conflict',
            `Conflicting plugin is installed: ${conflictId}`,
          );
        }
      }
      const updated = save({
        ...current,
        status: 'enabled',
        updatedAt: now().toISOString(),
      });
      emit('plugin.enabled', pluginId, {
        permissions: updated.grantedPermissions,
      });
      return updated;
    },

    disable(pluginId) {
      const current = get(pluginId);
      if (!current) {
        throw new PluginManagerError(
          'plugin_not_installed',
          `Plugin is not installed: ${pluginId}`,
        );
      }
      const updated = save({
        ...current,
        status: 'disabled',
        updatedAt: now().toISOString(),
      });
      emit('plugin.disabled', pluginId, {});
      return updated;
    },

    async update(pluginId) {
      const current = get(pluginId);
      const item = catalog.get(pluginId);
      if (!current || !item) {
        throw new PluginManagerError(
          'plugin_not_found',
          `Installed or catalog plugin was not found: ${pluginId}`,
        );
      }
      if (
        compareVersions(item.manifest.version, current.manifest.version) <=
        0
      ) {
        throw new PluginManagerError(
          'plugin_update_unavailable',
          'No newer trusted catalog version is available',
        );
      }
      const installPath = await writePackage(item.manifest);
      const grantedPermissions = current.grantedPermissions.filter(
        (permission) =>
          item.manifest.permissions.includes(permission),
      );
      const allGranted = item.manifest.permissions.every((permission) =>
        grantedPermissions.includes(permission),
      );
      const timestamp = now().toISOString();
      const updated = save({
        manifest: item.manifest,
        status: allGranted ? 'configured' : 'installed',
        packageDigest: item.packageDigest,
        installPath,
        grantedPermissions,
        installedAt: current.installedAt,
        updatedAt: timestamp,
      });
      emit('plugin.updated', pluginId, {
        fromVersion: current.manifest.version,
        toVersion: item.manifest.version,
        packageDigest: item.packageDigest,
      });
      return updated;
    },

    async uninstall(pluginId) {
      const current = get(pluginId);
      if (!current) {
        throw new PluginManagerError(
          'plugin_not_installed',
          `Plugin is not installed: ${pluginId}`,
        );
      }
      const installPath = assertInside(root, current.installPath);
      await rm(installPath, { recursive: true, force: true });
      options.database
        .prepare('DELETE FROM plugin_installations WHERE id = ?')
        .run(pluginId);
      emit('plugin.uninstalled', pluginId, {
        dataPreserved: true,
      });
    },

    async invoke(pluginId, input) {
      const current = get(pluginId);
      if (!current) {
        throw new PluginManagerError(
          'plugin_not_installed',
          `Plugin is not installed: ${pluginId}`,
        );
      }
      if (current.status !== 'enabled') {
        throw new PluginManagerError(
          'plugin_not_enabled',
          'Plugin must be enabled before invocation',
        );
      }
      if (current.manifest.entrypoint.handler !== 'markdown-report') {
        throw new PluginManagerError(
          'plugin_handler_unsupported',
          'The declarative handler is not supported by this runtime',
        );
      }
      const callId = `plugin.${idFactory()}`.slice(0, 128);
      try {
        options.budgetRuntime.reserve({
          callId,
          estimatedInputTokens: input.estimatedInputTokens,
          estimatedOutputTokens: input.estimatedOutputTokens,
          estimatedCostUsd: null,
          requestedDurationMs: input.requestedDurationMs,
          isRetry: false,
        });
      } catch (error) {
        if (error instanceof BudgetError) {
          emit('plugin.budget_rejected', pluginId, {
            code: error.code,
          }, 'warning');
        }
        throw error;
      }
      try {
        options.budgetRuntime.authorize(callId);
      } catch (error) {
        options.budgetRuntime.release(callId);
        throw error;
      }
      emit('plugin.invocation_started', pluginId, {
        reservationId: callId,
        operation: input.operation,
      });

      try {
        const output = renderMarkdownReport.render(input);
        if (Buffer.byteLength(output, 'utf8') > 64 * 1024) {
          throw new PluginManagerError(
            'plugin_output_too_large',
            'Plugin output exceeded 64 KiB',
          );
        }
        const inputTokens = Math.ceil(
          Buffer.byteLength(JSON.stringify(input), 'utf8') / 4,
        );
        const outputTokens = Math.ceil(
          Buffer.byteLength(output, 'utf8') / 4,
        );
        options.budgetRuntime.settle(callId, {
          trust: 'estimated',
          inputTokens,
          outputTokens,
          costUsd: null,
          durationMs: 0,
        });
        const result = PluginInvokeResultSchema.parse({
          pluginId,
          operation: input.operation,
          output,
          usageTrust: 'estimated',
          reservationId: callId,
        });
        emit('plugin.invocation_completed', pluginId, {
          reservationId: callId,
          outputDigest: createHash('sha256')
            .update(output, 'utf8')
            .digest('hex'),
          usageTrust: 'estimated',
        });
        return result;
      } catch (error) {
        options.budgetRuntime.settle(callId, {
          trust: 'unavailable',
          inputTokens: null,
          outputTokens: null,
          costUsd: null,
          durationMs: 0,
        });
        emit('plugin.invocation_failed', pluginId, {
          reservationId: callId,
          message: error instanceof Error ? error.message : 'plugin failed',
        }, 'error');
        throw error;
      }
    },

    dataPath,

    close() {
      options.database.close();
    },
  };
}
