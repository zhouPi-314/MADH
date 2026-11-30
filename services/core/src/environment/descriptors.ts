import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import { DEFAULT_ENVIRONMENT_PROBES } from './default-probes.js';
import type { EnvironmentProbeDescriptor } from './probe.js';

const CapabilitySchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
  })
  .strict();

const DescriptorSchema = z
  .object({
    id: z.string().min(1).max(128),
    displayName: z.string().min(1).max(128),
    category: z.enum([
      'runtime',
      'build-tool',
      'compiler',
      'ide',
      'database',
      'container',
      'shell',
      'package-manager',
      'other',
    ]),
    commands: z.array(z.string().min(1).max(2_048)).max(64),
    extraPaths: z.array(z.string().min(1).max(2_048)).max(64).optional(),
    versionArgs: z.array(z.string().max(2_048)).min(1).max(64),
    versionPattern: z.string().min(1).max(1_024).optional(),
    minimumVersion: z.string().min(1).max(64).optional(),
    smokeArgs: z.array(z.string().max(2_048)).min(1).max(64).optional(),
    timeoutMs: z.number().int().min(50).max(60_000).optional(),
    provides: z.array(CapabilitySchema).max(256).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.commands.length === 0 && !value.extraPaths?.length) {
      context.addIssue({
        code: 'custom',
        path: ['commands'],
        message: 'commands or extraPaths must contain at least one entry',
      });
    }
  });

const DescriptorFileSchema = z
  .object({
    version: z.literal('1.0'),
    includeDefaults: z.boolean().optional(),
    tools: z.array(DescriptorSchema).max(512),
  })
  .strict();

export async function loadEnvironmentProbes(
  filePath: string,
): Promise<EnvironmentProbeDescriptor[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return [...DEFAULT_ENVIRONMENT_PROBES];
    }
    throw error;
  }

  const parsed = DescriptorFileSchema.parse(JSON.parse(raw) as unknown);
  const merged = new Map(
    parsed.includeDefaults === false
      ? []
      : DEFAULT_ENVIRONMENT_PROBES.map((descriptor) => [
          descriptor.id,
          descriptor,
        ]),
  );
  for (const descriptor of parsed.tools as EnvironmentProbeDescriptor[]) {
    merged.set(descriptor.id, descriptor);
  }
  return [...merged.values()];
}
