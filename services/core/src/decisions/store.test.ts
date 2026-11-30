import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DecisionRecordSchema,
  type DecisionRecord,
} from '@madh/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from '../persistence/database.js';
import { evaluateDecision } from './strategies.js';
import { createDecisionStore } from './store.js';

const temporaryDirectories: string[] = [];
const at = '2026-11-29T07:00:00.000Z';

async function createDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'madh-decisions-'));
  temporaryDirectories.push(directory);
  return directory;
}

function decisionRecord(): DecisionRecord {
  const request = {
    projectId: 'project.madh',
    taskId: 'task.decision',
    question: 'Which option?',
    strategy: 'centralized' as const,
    candidates: [
      {
        id: 'candidate.a',
        title: 'A',
        description: '',
        evidenceScore: 90,
        risk: 20,
        estimatedCostUsd: null,
        estimatedDurationMs: null,
      },
      {
        id: 'candidate.b',
        title: 'B',
        description: '',
        evidenceScore: 70,
        risk: 40,
        estimatedCostUsd: null,
        estimatedDurationMs: null,
      },
    ],
    votes: [],
    constraints: {
      maxRisk: null,
      maxCostUsd: null,
      maxDurationMs: null,
      votingMaxRounds: 3,
    },
  };
  const evaluation = evaluateDecision(request);
  return DecisionRecordSchema.parse({
    id: 'decision.one',
    ...request,
    strategyUsed: evaluation.strategyUsed,
    strategyVersion: evaluation.strategyVersion,
    rounds: evaluation.rounds,
    result: {
      selectedCandidateId: evaluation.selectedCandidateId,
      score: evaluation.score,
      confidence: evaluation.confidence,
      rationale: evaluation.rationale,
      dissent: evaluation.dissent,
      degradedToBaseline: evaluation.degradedToBaseline,
      modelStatus: evaluation.modelStatus,
      metrics: evaluation.metrics,
    },
    status: 'active',
    override: null,
    createdAt: at,
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('DecisionStore', () => {
  it('persists machine decisions and human overrides across reopen', async () => {
    const directory = await createDirectory();
    const firstDatabase = openDatabase(directory);
    const firstStore = createDecisionStore(firstDatabase);
    firstStore.save(decisionRecord());
    firstStore.override('decision.one', {
      selectedCandidateId: 'candidate.b',
      reason: 'Human policy changed.',
      reviewer: 'local-user',
      createdAt: at,
    });
    firstStore.close();

    const secondDatabase = openDatabase(directory);
    const secondStore = createDecisionStore(secondDatabase);
    expect(secondStore.get('decision.one')).toMatchObject({
      status: 'overridden',
      result: { selectedCandidateId: 'candidate.a' },
      override: {
        selectedCandidateId: 'candidate.b',
        reason: 'Human policy changed.',
      },
    });
    expect(secondStore.list()).toHaveLength(1);
    secondStore.close();
  });

  it('rejects a second override without changing the first decision', async () => {
    const directory = await createDirectory();
    const database = openDatabase(directory);
    const store = createDecisionStore(database);
    store.save(decisionRecord());
    store.override('decision.one', {
      selectedCandidateId: 'candidate.b',
      reason: 'First override.',
      reviewer: 'local-user',
      createdAt: at,
    });

    expect(() =>
      store.override('decision.one', {
        selectedCandidateId: 'candidate.a',
        reason: 'Second override.',
        reviewer: 'local-user',
        createdAt: at,
      }),
    ).toThrow(/already overridden/i);
    expect(store.get('decision.one')?.override?.reason).toBe('First override.');
    store.close();
  });
});
