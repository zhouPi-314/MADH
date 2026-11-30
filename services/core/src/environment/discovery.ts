import {
  EnvironmentToolRecordSchema,
  type EnvironmentToolRecord,
} from '@madh/contracts';

import {
  probeEnvironmentTool,
  type EnvironmentProbeDescriptor,
} from './probe.js';

export interface EnvironmentDiscoveryOptions {
  concurrency?: number;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
}

async function failedRecord(
  descriptor: EnvironmentProbeDescriptor,
  error: unknown,
  observedAt: string,
  durationMs: number,
): Promise<EnvironmentToolRecord> {
  const message =
    error instanceof Error ? error.message : 'Environment probe failed';
  return EnvironmentToolRecordSchema.parse({
    id: descriptor.id,
    displayName: descriptor.displayName,
    category: descriptor.category,
    state: 'degraded',
    installed: false,
    executable: false,
    versionRecognized: false,
    versionCompatible: null,
    runnable: null,
    selectedPath: null,
    source: 'not_found',
    version: null,
    architecture: 'unknown',
    versionArgs: descriptor.versionArgs,
    pathCandidates: [],
    pathConflict: false,
    diagnostics: [message],
    evidence: [],
    capabilities: (descriptor.provides ?? []).map((capability) => ({
      ...capability,
      supported: false,
      evidence: 'Probe could not complete',
    })),
    detectedAt: observedAt,
    durationMs,
  });
}

export async function discoverEnvironment(
  descriptors: ReadonlyArray<EnvironmentProbeDescriptor>,
  options: EnvironmentDiscoveryOptions = {},
): Promise<EnvironmentToolRecord[]> {
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? 4, descriptors.length || 1),
  );
  const results = new Array<EnvironmentToolRecord>(descriptors.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < descriptors.length) {
      const index = nextIndex;
      nextIndex += 1;
      const descriptor = descriptors[index];
      if (!descriptor) {
        continue;
      }
      const startedAt = Date.now();
      try {
        const probeOptions = {
          ...(options.env ? { env: options.env } : {}),
          ...(options.now ? { now: options.now } : {}),
        };
        results[index] = await probeEnvironmentTool(
          descriptor,
          probeOptions,
        );
      } catch (error) {
        results[index] = await failedRecord(
          descriptor,
          error,
          (options.now ?? (() => new Date()))().toISOString(),
          Date.now() - startedAt,
        );
      }
    }
  }

  await Promise.all(
    Array.from({ length: concurrency }, () => worker()),
  );
  return results;
}
