import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import type { AgentDescriptor } from './discovery.js';

const ProcessProbeSchema = z
  .object({
    args: z.array(z.string().min(1).max(2_048)).min(1).max(64),
    successPattern: z.string().min(1).max(1_024),
    failureMeansRequired: z.boolean().optional(),
  })
  .strict();

const DescriptorSchema = z
  .object({
    id: z.string().min(1).max(128),
    displayName: z.string().min(1).max(128),
    provider: z.string().min(1).max(128),
    kind: z.enum(['cli', 'desktop', 'mcp', 'api']),
    adapterId: z.string().min(1).max(128),
    desktopUiProfile: z.enum(['workbuddy', 'doubao']).optional(),
    executablePath: z.string().min(1).max(2_048).optional(),
    endpoint: z.string().url().max(2_048).optional(),
    versionArgs: z.array(z.string().max(2_048)).min(1).max(64).optional(),
    versionPattern: z.string().min(1).max(1_024).optional(),
    authenticationProbe: ProcessProbeSchema.optional(),
    protocolProbe: z
      .object({
        args: z.array(z.string().min(1).max(2_048)).min(1).max(64),
        successPattern: z.string().min(1).max(1_024).optional(),
      })
      .strict()
      .optional(),
    authStatus: z.enum([
      'unknown',
      'required',
      'authenticated',
      'not_required',
    ]),
    costClass: z.enum([
      'free',
      'free_tier',
      'paid_per_use',
      'subscription',
      'local_compute',
      'unknown',
    ]),
    timeoutMs: z.number().int().min(50).max(60_000).optional(),
    execution: z
      .object({
        args: z.array(z.string().max(2_048)).max(64).default([]),
        environment: z
          .record(
            z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u),
            z.string().max(4_096),
          )
          .default({}),
        credentialEnvironment: z
          .record(
            z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/u),
            z.string().min(1).max(128),
          )
          .default({}),
        timeoutMs: z.number().int().min(50).max(24 * 60 * 60 * 1_000).optional(),
        cwd: z.string().min(1).max(2_048).optional(),
        nativeSandboxStrategy: z.enum(['codex-cli', 'dsh-headless']).optional(),
        readOnlyPaths: z.array(z.string().min(1).max(2_048)).max(32).default([]),
        readWritePaths: z.array(z.string().min(1).max(2_048)).max(32).default([]),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.kind === 'cli' && !value.executablePath) {
      context.addIssue({
        code: 'custom',
        path: ['executablePath'],
        message: 'CLI descriptors require executablePath',
      });
    }
    if (
      (value.kind === 'desktop' && !value.executablePath) ||
      ((value.kind === 'mcp' || value.kind === 'api') && !value.endpoint)
    ) {
      context.addIssue({
        code: 'custom',
        path: [value.kind === 'desktop' ? 'executablePath' : 'endpoint'],
        message: 'descriptor is missing its required location',
      });
    }
  });

const DescriptorFileSchema = z
  .object({
    version: z.literal('1.0'),
    agents: z.array(DescriptorSchema).max(256),
  })
  .strict();

export async function loadAgentDescriptors(
  filePath: string,
): Promise<AgentDescriptor[]> {
  const raw = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
  return DescriptorFileSchema.parse(raw).agents as AgentDescriptor[];
}
