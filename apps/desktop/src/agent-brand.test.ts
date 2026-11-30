import { describe, expect, it } from 'vitest';

import { resolveAgentBrandIcon } from './agent-brand.js';

describe('resolveAgentBrandIcon', () => {
  it('resolves configured Agent identities to their official product icons', () => {
    for (const [id, tone] of [
      ['agent.codex-cli', 'codex'],
      ['agent.deepseek-harness', 'deepseek'],
      ['agent.doubao-desktop', 'doubao'],
      ['agent.workbuddy-desktop', 'workbuddy'],
    ] as const) {
      expect(
        resolveAgentBrandIcon({
          id,
          displayName: 'ignored',
          provider: 'ignored',
        })?.tone,
      ).toBe(tone);
    }
  });

  it('falls back to provider tokens for compatible future descriptors', () => {
    expect(
      resolveAgentBrandIcon({
        id: 'agent.future-deepseek',
        displayName: 'DeepSeek CLI',
        provider: 'DeepSeek',
      })?.tone,
    ).toBe('deepseek');
  });

  it('returns null when no trusted brand asset matches', () => {
    expect(
      resolveAgentBrandIcon({
        id: 'agent.unknown',
        displayName: 'Unknown Agent',
        provider: 'Example',
      }),
    ).toBeNull();
  });
});
