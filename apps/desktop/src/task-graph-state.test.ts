import type { TaskAcceptanceGate } from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import { applyReviewEvidence } from './task-graph-state.js';

describe('applyReviewEvidence', () => {
  it('passes review and manual gates without impersonating test evidence', () => {
    const gates: TaskAcceptanceGate[] = [
      {
        id: 'gate.test',
        name: 'Automated tests',
        kind: 'test',
        status: 'pending',
        evidence: null,
      },
      {
        id: 'gate.review',
        name: 'Code review',
        kind: 'review',
        status: 'pending',
        evidence: null,
      },
    ];

    expect(applyReviewEvidence(gates, 'Reviewer approved v3')).toEqual([
      gates[0],
      {
        ...gates[1],
        status: 'passed',
        evidence: 'Reviewer approved v3',
      },
    ]);
  });

  it('creates a review gate when the task originally had none', () => {
    expect(applyReviewEvidence([], 'Reviewed')).toEqual([
      {
        id: 'gate.review',
        name: 'Review approved',
        kind: 'review',
        status: 'passed',
        evidence: 'Reviewed',
      },
    ]);
  });

  it('passes every gate with a verified execution evidence reference', () => {
    const gates: TaskAcceptanceGate[] = [
      {
        id: 'gate.test',
        name: 'Automated tests',
        kind: 'test',
        status: 'pending',
        evidence: null,
      },
      {
        id: 'gate.review',
        name: 'Code review',
        kind: 'review',
        status: 'pending',
        evidence: null,
      },
    ];

    expect(
      applyReviewEvidence(gates, 'execution:execution.verified'),
    ).toEqual(
      gates.map((gate) => ({
        ...gate,
        status: 'passed',
        evidence: 'execution:execution.verified',
      })),
    );
  });
});
