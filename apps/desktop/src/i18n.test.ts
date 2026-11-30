import { describe, expect, it } from 'vitest';

import { createTranslator, detectLocale } from './i18n.js';

describe('createTranslator', () => {
  it('translates Chinese UI messages and falls back for unknown text', () => {
    const t = createTranslator('zh-CN');
    expect(t('Overview')).toBe('概览');
    expect(t('Unknown technical label')).toBe('Unknown technical label');
  });

  it('interpolates counted messages', () => {
    const t = createTranslator('en');
    expect(t('{count} tools', { count: 3 })).toBe('3 tools');
  });
});

describe('detectLocale', () => {
  it('uses Chinese only for Chinese language tags', () => {
    expect(detectLocale('zh-CN')).toBe('zh-CN');
    expect(detectLocale('en-US')).toBe('en');
  });
});

