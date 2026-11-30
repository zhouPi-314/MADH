import { z } from 'zod';

export const EnvironmentCategorySchema = z.enum([
  'runtime',
  'build-tool',
  'compiler',
  'ide',
  'database',
  'container',
  'shell',
  'package-manager',
  'other',
]);

export const EnvironmentArchitectureSchema = z.enum([
  'x64',
  'x86',
  'arm64',
  'unknown',
]);

export const EnvironmentToolStateSchema = z.enum([
  'ready',
  'degraded',
  'missing',
]);

export const EnvironmentEvidenceSchema = z
  .object({
    kind: z.enum(['file', 'process', 'environment']),
    source: z.string().min(1).max(2_048),
    summary: z.string().min(1).max(2_048),
    observedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const EnvironmentPathCandidateSchema = z
  .object({
    path: z.string().min(1).max(2_048),
    source: z.enum(['path', 'configured']),
    order: z.number().int().nonnegative(),
    executable: z.boolean(),
    version: z.string().min(1).max(256).nullable(),
    error: z.string().min(1).max(2_048).nullable(),
  })
  .strict();

export const EnvironmentCapabilitySchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    supported: z.boolean(),
    evidence: z.string().min(1).max(2_048),
  })
  .strict();

export const EnvironmentToolRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    displayName: z.string().min(1).max(128),
    category: EnvironmentCategorySchema,
    state: EnvironmentToolStateSchema,
    installed: z.boolean(),
    executable: z.boolean(),
    versionRecognized: z.boolean(),
    versionCompatible: z.boolean().nullable(),
    runnable: z.boolean().nullable(),
    selectedPath: z.string().min(1).max(2_048).nullable(),
    source: z.enum(['path', 'configured', 'not_found']),
    version: z.string().min(1).max(256).nullable(),
    architecture: EnvironmentArchitectureSchema,
    versionArgs: z.array(z.string().max(2_048)).max(64),
    pathCandidates: z.array(EnvironmentPathCandidateSchema).max(64),
    pathConflict: z.boolean(),
    diagnostics: z.array(z.string().min(1).max(2_048)).max(64),
    evidence: z.array(EnvironmentEvidenceSchema).max(256),
    capabilities: z.array(EnvironmentCapabilitySchema).max(256),
    detectedAt: z.string().datetime({ offset: true }),
    durationMs: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.state === 'ready' && (!value.executable || !value.versionRecognized)) {
      context.addIssue({
        code: 'custom',
        path: ['state'],
        message: 'ready state requires executable and recognized version evidence',
      });
    }
    if (value.runnable === true && !value.executable) {
      context.addIssue({
        code: 'custom',
        path: ['runnable'],
        message: 'runnable requires executable evidence',
      });
    }
    if (value.versionRecognized && value.version === null) {
      context.addIssue({
        code: 'custom',
        path: ['version'],
        message: 'recognized version requires a version value',
      });
    }
    if (!value.installed && value.pathCandidates.length > 0) {
      context.addIssue({
        code: 'custom',
        path: ['pathCandidates'],
        message: 'missing tool cannot have executable path candidates',
      });
    }
    if (value.installed && value.pathCandidates.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['pathCandidates'],
        message: 'installed tool requires at least one path candidate',
      });
    }
  });

export const EnvironmentSnapshotCapabilitySchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    supported: z.boolean(),
    evidence: z.array(z.string().min(1).max(128)).max(256),
  })
  .strict();

export const EnvironmentSnapshotSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    lastDetectedAt: z.string().datetime({ offset: true }).nullable(),
    tools: z.array(EnvironmentToolRecordSchema).max(512),
    capabilities: z.array(EnvironmentSnapshotCapabilitySchema).max(1_024),
  })
  .strict();

export type EnvironmentCategory = z.infer<
  typeof EnvironmentCategorySchema
>;
export type EnvironmentArchitecture = z.infer<
  typeof EnvironmentArchitectureSchema
>;
export type EnvironmentToolState = z.infer<
  typeof EnvironmentToolStateSchema
>;
export type EnvironmentEvidence = z.infer<
  typeof EnvironmentEvidenceSchema
>;
export type EnvironmentPathCandidate = z.infer<
  typeof EnvironmentPathCandidateSchema
>;
export type EnvironmentCapability = z.infer<
  typeof EnvironmentCapabilitySchema
>;
export type EnvironmentToolRecord = z.infer<
  typeof EnvironmentToolRecordSchema
>;
export type EnvironmentSnapshotCapability = z.infer<
  typeof EnvironmentSnapshotCapabilitySchema
>;
export type EnvironmentSnapshot = z.infer<
  typeof EnvironmentSnapshotSchema
>;
