import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface GpuResource {
  available: boolean;
  name: string | null;
  totalVramBytes: number | null;
  freeVramBytes: number | null;
  reason: string | null;
}

export interface ResourceSnapshot {
  capturedAt: string;
  cpu: {
    logicalCores: number;
    loadPercent: number | null;
  };
  memory: {
    totalBytes: number;
    freeBytes: number;
    reserveBytes: number;
    availableForTasksBytes: number;
  };
  process: {
    rssBytes: number;
  };
  gpu: GpuResource;
  recommendedConcurrency: number;
}

interface ResourceInputs {
  now?: () => Date;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  processRssBytes: number;
  logicalCores: number;
  loadAverage: number[];
  reserveRatio?: number;
  taskMemoryBudgetBytes?: number;
}

export function recommendedConcurrency(input: {
  memory: Pick<
    ResourceSnapshot['memory'],
    'availableForTasksBytes'
  >;
  cpu: Pick<ResourceSnapshot['cpu'], 'logicalCores' | 'loadPercent'>;
}): number {
  const taskBudget = 512 * 1024 ** 2;
  const memorySlots = Math.floor(
    input.memory.availableForTasksBytes / taskBudget,
  );
  const cpuSlots =
    input.cpu.loadPercent === null
      ? input.cpu.logicalCores
      : Math.max(
          1,
          Math.floor(
            input.cpu.logicalCores * ((100 - input.cpu.loadPercent) / 100),
          ),
        );
  return Math.max(1, Math.min(4, memorySlots, cpuSlots));
}

export function snapshotResources(inputs: ResourceInputs): ResourceSnapshot {
  const reserveRatio = inputs.reserveRatio ?? 0.2;
  const reserveBytes = inputs.totalMemoryBytes * reserveRatio;
  const availableForTasksBytes = Math.max(
    0,
    inputs.freeMemoryBytes - reserveBytes,
  );
  const loadOne = inputs.loadAverage[0];
  const cpu = {
    logicalCores: inputs.logicalCores,
    loadPercent:
      loadOne === undefined || loadOne <= 0
        ? null
        : Math.min(100, (loadOne / inputs.logicalCores) * 100),
  };
  const memory = {
    totalBytes: inputs.totalMemoryBytes,
    freeBytes: inputs.freeMemoryBytes,
    reserveBytes,
    availableForTasksBytes,
  };

  return {
    capturedAt: (inputs.now ?? (() => new Date()))().toISOString(),
    cpu,
    memory,
    process: {
      rssBytes: inputs.processRssBytes,
    },
    gpu: {
      available: false,
      name: null,
      totalVramBytes: null,
      freeVramBytes: null,
      reason: 'No GPU resource provider is configured',
    },
    recommendedConcurrency: recommendedConcurrency({ cpu, memory }),
  };
}

export function snapshotCurrentResources(): ResourceSnapshot {
  return snapshotResources({
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    processRssBytes: process.memoryUsage().rss,
    logicalCores: os.cpus().length,
    loadAverage: os.loadavg(),
  });
}

export function parseNvidiaSmiOutput(output: string): GpuResource | null {
  const line = output
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .find(Boolean);
  if (!line) return null;
  const match = /^(.*?),\s*(\d+),\s*(\d+)$/u.exec(line);
  if (!match) return null;
  const totalMib = Number(match[2]);
  const freeMib = Number(match[3]);
  if (!Number.isFinite(totalMib) || !Number.isFinite(freeMib)) {
    return null;
  }
  return {
    available: true,
    name: match[1]?.trim() || 'NVIDIA GPU',
    totalVramBytes: totalMib * 1024 ** 2,
    freeVramBytes: freeMib * 1024 ** 2,
    reason: null,
  };
}

export async function queryGpuResources(
  timeoutMs = 2_000,
): Promise<GpuResource> {
  if (process.platform !== 'win32') {
    return {
      available: false,
      name: null,
      totalVramBytes: null,
      freeVramBytes: null,
      reason: 'No GPU resource provider is configured',
    };
  }
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi.exe',
      [
        '--query-gpu=name,memory.total,memory.free',
        '--format=csv,noheader,nounits',
      ],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 },
    );
    return (
      parseNvidiaSmiOutput(stdout) ?? {
        available: false,
        name: null,
        totalVramBytes: null,
        freeVramBytes: null,
        reason: 'nvidia-smi output was not recognized',
      }
    );
  } catch {
    return {
      available: false,
      name: null,
      totalVramBytes: null,
      freeVramBytes: null,
      reason: 'No verified GPU provider is available',
    };
  }
}

export async function snapshotCurrentResourcesWithGpu(): Promise<ResourceSnapshot> {
  return {
    ...snapshotCurrentResources(),
    gpu: await queryGpuResources(),
  };
}

