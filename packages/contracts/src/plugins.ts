import { z } from 'zod';

const Id = z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+$/u, 'plugin id is invalid');
const Timestamp = z.string().datetime({ offset: true });
const Version = z.string().regex(/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/iu, 'version must use semver');

export const PluginPermissionSchema = z.enum([
  'report.content',
  'filesystem.read',
  'network',
  'process.spawn',
]);

export const PluginDependencySchema = z
  .object({
    pluginId: Id,
    version: z.string().min(1).max(64),
  })
  .strict();

export const PluginManifestSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    id: Id,
    name: z.string().trim().min(1).max(160),
    version: Version,
    publisher: z.string().trim().min(1).max(160),
    description: z.string().max(4_096),
    source: z.enum(['builtin', 'local', 'trusted_catalog']),
    homepage: z.string().url().max(2_048).nullable(),
    repository: z.string().url().max(2_048).nullable(),
    license: z.string().min(1).max(128),
    licenseUrl: z.string().url().max(2_048).nullable(),
    supportedPlatforms: z
      .array(z.enum(['win32', 'darwin', 'linux']))
      .min(1)
      .max(3),
    compatibility: z
      .object({
        minCoreVersion: Version,
        maxCoreVersion: Version.nullable(),
      })
      .strict(),
    dependencies: z.array(PluginDependencySchema).max(64).default([]),
    conflicts: z.array(Id).max(64).default([]),
    capabilities: z
      .array(z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+$/u))
      .min(1)
      .max(128),
    permissions: z.array(PluginPermissionSchema).max(32),
    entrypoint: z
      .object({
        kind: z.literal('declarative'),
        handler: z.literal('markdown-report'),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.permissions).size !== value.permissions.length) {
      context.addIssue({
        code: 'custom',
        path: ['permissions'],
        message: 'plugin permissions must be unique',
      });
    }
    if (new Set(value.dependencies.map((item) => item.pluginId)).size !== value.dependencies.length) {
      context.addIssue({
        code: 'custom',
        path: ['dependencies'],
        message: 'plugin dependencies must be unique',
      });
    }
  });

export const PluginStatusSchema = z.enum([
  'available',
  'installed',
  'configured',
  'enabled',
  'disabled',
  'update_available',
]);

export const PluginInstallationSchema = z
  .object({
    manifest: PluginManifestSchema,
    status: PluginStatusSchema,
    packageDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    installPath: z.string().min(1).max(2_048),
    grantedPermissions: z.array(PluginPermissionSchema).max(32),
    installedAt: Timestamp,
    updatedAt: Timestamp,
  })
  .strict()
  .superRefine((value, context) => {
    const granted = new Set(value.grantedPermissions);
    if (
      (value.status === 'configured' ||
        value.status === 'enabled' ||
        value.status === 'disabled' ||
        value.status === 'update_available') &&
      value.manifest.permissions.some((permission) => !granted.has(permission))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['grantedPermissions'],
        message: 'configured plugin requires all required permissions',
      });
    }
  });

export const PluginCatalogItemSchema = z
  .object({
    manifest: PluginManifestSchema,
    packageDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    installed: PluginInstallationSchema.nullable(),
    available: z.boolean(),
  })
  .strict();

export const PluginPermissionRequestSchema = z
  .object({
    permissions: z.array(PluginPermissionSchema).max(32),
  })
  .strict();

export const PluginInvokeRequestSchema = z
  .object({
    operation: z.literal('render_markdown'),
    title: z.string().trim().min(1).max(256),
    summary: z.string().max(8_192).default(''),
    sections: z
      .array(
        z
          .object({
            heading: z.string().trim().min(1).max(256),
            content: z.string().max(32_768),
          })
          .strict(),
      )
      .max(128),
    estimatedInputTokens: z.number().int().positive().default(1_000),
    estimatedOutputTokens: z.number().int().positive().default(1_000),
    requestedDurationMs: z.number().int().positive().max(60_000).default(5_000),
  })
  .strict();

export const PluginInvokeResultSchema = z
  .object({
    pluginId: Id,
    operation: z.literal('render_markdown'),
    output: z.string().max(64 * 1024),
    usageTrust: z.literal('estimated'),
    reservationId: z.string().min(1).max(128),
  })
  .strict();

export type PluginPermission = z.infer<typeof PluginPermissionSchema>;
export type PluginManifest = z.infer<typeof PluginManifestSchema>;
export type PluginStatus = z.infer<typeof PluginStatusSchema>;
export type PluginInstallation = z.infer<typeof PluginInstallationSchema>;
export type PluginCatalogItem = z.infer<typeof PluginCatalogItemSchema>;
export type PluginPermissionRequest = z.infer<
  typeof PluginPermissionRequestSchema
>;
export type PluginInvokeRequest = z.infer<typeof PluginInvokeRequestSchema>;
export type PluginInvokeResult = z.infer<typeof PluginInvokeResultSchema>;
