import { createHash } from 'node:crypto';

import {
  PluginManifestSchema,
  type PluginInvokeRequest,
  type PluginManifest,
} from '@madh/contracts';

import { canonicalJson } from '../execution/evidence.js';

const manifest = PluginManifestSchema.parse({
  schemaVersion: '1.0',
  id: 'plugin.markdown-report',
  name: 'Markdown Report',
  version: '1.0.0',
  publisher: 'MADH Contributors',
  description:
    'Renders structured local report content as Markdown without network or filesystem access.',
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
    kind: 'declarative',
    handler: 'markdown-report',
  },
});

export function pluginDigest(value: PluginManifest): string {
  return createHash('sha256')
    .update(canonicalJson(value), 'utf8')
    .digest('hex');
}

export const renderMarkdownReport = {
  digest: pluginDigest,
  render(request: PluginInvokeRequest): string {
    const sections = request.sections
      .map(
        (section) =>
          `## ${section.heading}\n\n${section.content.trim()}`,
      )
      .join('\n\n');
    return [
      `# ${request.title}`,
      request.summary.trim() ? request.summary.trim() : null,
      sections || null,
      `Generated locally by ${manifest.name} ${manifest.version}.`,
    ]
      .filter((part): part is string => part !== null)
      .join('\n\n');
  },
};

export function createBuiltinPluginCatalog() {
  return [
    {
      manifest: PluginManifestSchema.parse(manifest),
      packageDigest: pluginDigest(manifest),
    },
  ];
}

export const BUILTIN_PLUGIN_CATALOG = createBuiltinPluginCatalog();
