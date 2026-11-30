import { describe, expect, it } from 'vitest';

import {
  PluginInstallationSchema,
  PluginManifestSchema,
} from './plugins.js';

const at = '2026-11-29T08:00:00.000Z';

function manifest() {
  return {
    schemaVersion: '1.0' as const,
    id: 'plugin.markdown-report',
    name: 'Markdown Report',
    version: '1.0.0',
    publisher: 'MADH Contributors',
    description: 'Renders a report from structured local content.',
    source: 'builtin',
    homepage: null,
    repository: null,
    license: 'UNLICENSED',
    licenseUrl: null,
    supportedPlatforms: ['win32'],
    compatibility: {
      minCoreVersion: '0.1.0',
      maxCoreVersion: null,
    },
    dependencies: [],
    conflicts: [],
    capabilities: ['report.markdown'],
    permissions: ['report.content'],
    entrypoint: {
      kind: 'declarative' as const,
      handler: 'markdown-report',
    },
  };
}

describe('PluginManifestSchema', () => {
  it('accepts a versioned declarative manifest with explicit permissions', () => {
    expect(PluginManifestSchema.parse(manifest())).toMatchObject({
      id: 'plugin.markdown-report',
      entrypoint: { kind: 'declarative', handler: 'markdown-report' },
      permissions: ['report.content'],
    });
  });

  it('rejects unknown permissions and unsafe plugin identifiers', () => {
    expect(() =>
      PluginManifestSchema.parse({
        ...manifest(),
        id: '../escape',
        permissions: ['filesystem.write-all'],
      }),
    ).toThrow(/plugin id|permission/i);
  });
});

describe('PluginInstallationSchema', () => {
  it('separates installation, configuration, and enabled state', () => {
    expect(
      PluginInstallationSchema.parse({
        manifest: manifest(),
        status: 'enabled',
        packageDigest:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        installPath: 'D:\\MADH_Data\\V1.0\\plugins\\plugin.markdown-report\\1.0.0',
        grantedPermissions: ['report.content'],
        installedAt: at,
        updatedAt: at,
      }),
    ).toMatchObject({
      status: 'enabled',
      grantedPermissions: ['report.content'],
    });
  });

  it('rejects enabled status without every declared permission', () => {
    expect(() =>
      PluginInstallationSchema.parse({
        manifest: manifest(),
        status: 'enabled',
        packageDigest:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        installPath: 'D:\\MADH_Data\\V1.0\\plugins\\plugin.markdown-report\\1.0.0',
        grantedPermissions: [],
        installedAt: at,
        updatedAt: at,
      }),
    ).toThrow(/required permissions/i);
  });
});
