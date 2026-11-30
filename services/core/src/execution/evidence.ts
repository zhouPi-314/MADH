import {
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import type { SecureCredentialStore } from '../security/credentials.js';

export const EXECUTION_EVIDENCE_KEY_ID = 'execution-v1';
export const EXECUTION_EVIDENCE_KEY = 'madh.internal.execution-evidence';

export interface ExecutionEvidenceSigner {
  readonly keyId: string;
  sign(payload: unknown): string;
  verify(payload: unknown, signature: string): boolean;
}

export function canonicalJson(value: unknown): string {
  const normalize = (current: unknown): unknown => {
    if (Array.isArray(current)) {
      return current.map(normalize);
    }
    if (
      current !== null &&
      typeof current === 'object' &&
      Object.getPrototypeOf(current) === Object.prototype
    ) {
      return Object.fromEntries(
        Object.entries(current as Record<string, unknown>)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, item]) => [key, normalize(item)]),
      );
    }
    return current;
  };

  return JSON.stringify(normalize(value));
}

export function createHmacExecutionSigner(
  secret: string,
): ExecutionEvidenceSigner {
  if (secret.length < 16) {
    throw new Error('execution evidence secret must contain at least 16 characters');
  }
  const key = Buffer.from(secret, 'utf8');
  const digest = (payload: unknown) =>
    createHmac('sha256', key).update(canonicalJson(payload)).digest();

  return {
    keyId: EXECUTION_EVIDENCE_KEY_ID,
    sign(payload) {
      return digest(payload).toString('hex');
    },
    verify(payload, signature) {
      if (!/^[a-f0-9]{64}$/u.test(signature)) {
        return false;
      }
      const expected = digest(payload);
      const supplied = Buffer.from(signature, 'hex');
      return (
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected)
      );
    },
  };
}

export async function ensureExecutionEvidenceSigner(
  credentials: SecureCredentialStore,
): Promise<ExecutionEvidenceSigner> {
  const stored = await credentials.get(EXECUTION_EVIDENCE_KEY);
  const secret = stored ?? randomBytes(32).toString('base64url');
  if (!stored) {
    await credentials.set(EXECUTION_EVIDENCE_KEY, secret);
  }
  return createHmacExecutionSigner(secret);
}
