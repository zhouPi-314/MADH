import { describe, expect, it } from 'vitest';

import {
  EnvironmentSnapshotSchema,
  EnvironmentToolRecordSchema,
} from './environment.js';

const observedAt = '2026-11-27T14:30:00.000Z';

function readyRecord() {
  return {
    id: 'runtime.node',
    displayName: 'Node.js',
    category: 'runtime',
    state: 'ready',
    installed: true,
    executable: true,
    versionRecognized: true,
    versionCompatible: true,
    runnable: true,
    selectedPath: 'C:\\Program Files\\nodejs\\node.exe',
    source: 'path',
    version: '24.16.0',
    architecture: 'x64',
    versionArgs: ['--version'],
    pathCandidates: [
      {
        path: 'C:\\Program Files\\nodejs\\node.exe',
        source: 'path',
        order: 0,
        executable: true,
        version: '24.16.0',
        error: null,
      },
    ],
    pathConflict: false,
    diagnostics: [],
    evidence: [
      {
        kind: 'file',
        source: 'C:\\Program Files\\nodejs\\node.exe',
        summary: 'Executable exists',
        observedAt,
      },
    ],
    capabilities: [
      {
        id: 'node.runtime',
        name: 'Node.js runtime',
        supported: true,
        evidence: 'Version and smoke probes succeeded',
      },
    ],
    detectedAt: observedAt,
    durationMs: 42,
  };
}

describe('EnvironmentToolRecordSchema', () => {
  it('accepts an evidence-backed ready tool', () => {
    expect(EnvironmentToolRecordSchema.parse(readyRecord())).toMatchObject({
      id: 'runtime.node',
      state: 'ready',
      runnable: true,
    });
  });

  it('rejects a runnable claim without executable evidence', () => {
    expect(() =>
      EnvironmentToolRecordSchema.parse({
        ...readyRecord(),
        installed: false,
        executable: false,
        selectedPath: null,
        runnable: true,
      }),
    ).toThrow(/runnable requires executable evidence/i);
  });

  it('rejects a recognized version without a parsed value', () => {
    expect(() =>
      EnvironmentToolRecordSchema.parse({
        ...readyRecord(),
        version: null,
      }),
    ).toThrow(/recognized version requires a version value/i);
  });

  it('rejects a ready state without executable and version evidence', () => {
    expect(() =>
      EnvironmentToolRecordSchema.parse({
        ...readyRecord(),
        state: 'ready',
        installed: false,
        executable: false,
        versionRecognized: false,
        versionCompatible: null,
        runnable: null,
        selectedPath: null,
        source: 'not_found',
        version: null,
        architecture: 'unknown',
        pathCandidates: [],
      }),
    ).toThrow(/ready state requires executable and recognized version evidence/i);
  });
});

describe('EnvironmentSnapshotSchema', () => {
  it('accepts a registry snapshot with planner capabilities', () => {
    expect(
      EnvironmentSnapshotSchema.parse({
        schemaVersion: '1.0',
        lastDetectedAt: observedAt,
        tools: [readyRecord()],
        capabilities: [
          {
            id: 'node.runtime',
            name: 'Node.js runtime',
            supported: true,
            evidence: ['runtime.node'],
          },
        ],
      }),
    ).toMatchObject({
      schemaVersion: '1.0',
      tools: [{ id: 'runtime.node' }],
    });
  });
});
