import { z } from 'zod';

export const AgentKindSchema = z.enum(['cli', 'desktop', 'mcp', 'api']);
export const VerificationLevelSchema = z.enum([
  'discovered',
  'executable',
  'authenticated',
  'callable',
]);
export const AgentAuthStatusSchema = z.enum([
  'unknown',
  'required',
  'authenticated',
  'not_required',
]);
export const AgentHealthSchema = z.enum([
  'unknown',
  'healthy',
  'degraded',
  'offline',
]);
export const AgentCostClassSchema = z.enum([
  'free',
  'free_tier',
  'paid_per_use',
  'subscription',
  'local_compute',
  'unknown',
]);

export const AgentEvidenceSchema = z
  .object({
    kind: z.enum(['file', 'process', 'protocol', 'network', 'manual']),
    source: z.string().min(1).max(2_048),
    summary: z.string().min(1).max(2_048),
    observedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const AgentCapabilitySchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    supported: z.boolean(),
    evidence: z.string().min(1).max(1_024),
  })
  .strict();

export const AgentRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    displayName: z.string().min(1).max(128),
    provider: z.string().min(1).max(128),
    kind: AgentKindSchema,
    adapterId: z.string().min(1).max(128),
    source: z.string().min(1).max(128),
    version: z.string().min(1).max(128).nullable(),
    installLocation: z.string().min(1).max(2_048).nullable(),
    endpoint: z.string().min(1).max(2_048).nullable(),
    authStatus: AgentAuthStatusSchema,
    verificationLevel: VerificationLevelSchema,
    health: AgentHealthSchema,
    costClass: AgentCostClassSchema,
    capabilities: z.array(AgentCapabilitySchema).max(256),
    evidence: z.array(AgentEvidenceSchema).min(1).max(256),
    lastCheckedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.verificationLevel === 'authenticated' ||
        value.verificationLevel === 'callable') &&
      value.authStatus !== 'authenticated' &&
      value.authStatus !== 'not_required'
    ) {
      context.addIssue({
        code: 'custom',
        path: ['verificationLevel'],
        message: 'authenticated or callable verification requires auth evidence',
      });
    }

    if (
      value.verificationLevel === 'callable' &&
      !value.evidence.some((item) => item.kind === 'protocol')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['verificationLevel'],
        message: 'callable verification requires protocol evidence',
      });
    }

    if (
      value.verificationLevel === 'executable' &&
      !value.evidence.some(
        (item) => item.kind === 'file' || item.kind === 'process',
      )
    ) {
      context.addIssue({
        code: 'custom',
        path: ['verificationLevel'],
        message: 'executable verification requires file or process evidence',
      });
    }
  });

export const RoleRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    description: z.string().max(2_048),
    permissions: z.array(z.string().min(1).max(128)).max(256),
  })
  .strict();

export const RoleBindingSchema = z
  .object({
    roleId: z.string().min(1).max(128),
    agentId: z.string().min(1).max(128),
    enabled: z.boolean(),
  })
  .strict();

export type AgentKind = z.infer<typeof AgentKindSchema>;
export type VerificationLevel = z.infer<typeof VerificationLevelSchema>;
export type AgentAuthStatus = z.infer<typeof AgentAuthStatusSchema>;
export type AgentHealth = z.infer<typeof AgentHealthSchema>;
export type AgentCostClass = z.infer<typeof AgentCostClassSchema>;
export type AgentEvidence = z.infer<typeof AgentEvidenceSchema>;
export type AgentCapability = z.infer<typeof AgentCapabilitySchema>;
export type AgentRecord = z.infer<typeof AgentRecordSchema>;
export type RoleRecord = z.infer<typeof RoleRecordSchema>;
export type RoleBinding = z.infer<typeof RoleBindingSchema>;
