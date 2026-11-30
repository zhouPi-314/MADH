import type { TaskAcceptanceGate } from '@madh/contracts';

export function applyReviewEvidence(
  gates: TaskAcceptanceGate[],
  evidence: string,
): TaskAcceptanceGate[] {
  if (gates.length === 0) {
    return [
      {
        id: 'gate.review',
        name: 'Review approved',
        kind: 'review',
        status: 'passed',
        evidence,
      },
    ];
  }

  if (evidence.startsWith('execution:')) {
    return gates.map((gate) => ({
      ...gate,
      status: 'passed',
      evidence,
    }));
  }

  return gates.map((gate) =>
    gate.kind === 'review' || gate.kind === 'manual'
      ? {
          ...gate,
          status: 'passed',
          evidence,
        }
      : gate,
  );
}
