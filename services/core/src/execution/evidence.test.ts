import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  createHmacExecutionSigner,
  ensureExecutionEvidenceSigner,
} from './evidence.js';

const payload = {
  executionId: 'execution.one',
  taskId: 'task.one',
  usage: {
    trust: 'unavailable',
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    durationMs: 1,
  },
};
const testSecret = 'test-secret-0123456789';

describe('execution evidence signer', () => {
  it('canonicalizes object key order before signing', () => {
    expect(
      canonicalJson({
        z: 1,
        a: { y: 2, x: 3 },
      }),
    ).toBe('{"a":{"x":3,"y":2},"z":1}');
  });

  it('verifies a signed payload', () => {
    const signer = createHmacExecutionSigner(testSecret);
    const signature = signer.sign(payload);

    expect(signer.verify(payload, signature)).toBe(true);
    expect(signer.keyId).toBe('execution-v1');
  });

  it('rejects a payload changed after signing', () => {
    const signer = createHmacExecutionSigner(testSecret);
    const signature = signer.sign(payload);

    expect(
      signer.verify(
        {
          ...payload,
          taskId: 'task.changed',
        },
        signature,
      ),
    ).toBe(false);
  });

  it('rejects malformed signatures without throwing', () => {
    const signer = createHmacExecutionSigner(testSecret);

    expect(signer.verify(payload, 'not-hex')).toBe(false);
  });

  it('creates one durable secret and reuses it on restart', async () => {
    let stored: string | null = null;
    let writes = 0;
    const credentials = {
      async set(_key: string, value: string) {
        writes += 1;
        stored = value;
      },
      async get() {
        return stored;
      },
      delete() {},
      listKeys() {
        return [];
      },
    };

    const first = await ensureExecutionEvidenceSigner(credentials);
    const second = await ensureExecutionEvidenceSigner(credentials);
    const signature = first.sign(payload);

    expect(writes).toBe(1);
    expect(second.verify(payload, signature)).toBe(true);
  });
});
