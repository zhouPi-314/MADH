import { describe, expect, it } from 'vitest';

import {
  parseNvidiaSmiOutput,
  recommendedConcurrency,
  snapshotResources,
} from './provider.js';

const now = () => new Date('2026-11-28T09:20:00.000Z');

describe('snapshotResources', () => {
  it('keeps a safety reserve and reports missing GPU state as unknown', () => {
    const snapshot = snapshotResources({
      now,
      totalMemoryBytes: 16 * 1024 ** 3,
      freeMemoryBytes: 8 * 1024 ** 3,
      processRssBytes: 300 * 1024 ** 2,
      logicalCores: 16,
      loadAverage: [2, 2, 2],
    });

    expect(snapshot.memory.reserveBytes).toBe(3.2 * 1024 ** 3);
    expect(snapshot.memory.availableForTasksBytes).toBe(4.8 * 1024 ** 3);
    expect(snapshot.gpu).toEqual({
      available: false,
      name: null,
      totalVramBytes: null,
      freeVramBytes: null,
      reason: 'No GPU resource provider is configured',
    });
  });

  it('parses a trustworthy nvidia-smi VRAM reading', () => {
    expect(
      parseNvidiaSmiOutput('NVIDIA GeForce RTX 4050 Laptop GPU, 6141, 5911'),
    ).toEqual({
      available: true,
      name: 'NVIDIA GeForce RTX 4050 Laptop GPU',
      totalVramBytes: 6141 * 1024 ** 2,
      freeVramBytes: 5911 * 1024 ** 2,
      reason: null,
    });
  });

  it('uses conservative concurrency from memory and CPU availability', () => {
    expect(
      recommendedConcurrency({
        memory: {
          totalBytes: 16 * 1024 ** 3,
          freeBytes: 8 * 1024 ** 3,
          reserveBytes: 3.2 * 1024 ** 3,
          availableForTasksBytes: 4.8 * 1024 ** 3,
        },
        cpu: { logicalCores: 16, loadPercent: 50 },
      }),
    ).toBe(4);
  });
});

