import { describe, expect, it } from 'vitest';

import {
  getDesktopUiProfile,
  matchDesktopUiPage,
} from './desktop-ui.js';

describe('desktop UI adapter profiles', () => {
  it('binds WorkBuddy and Doubao to loopback-only CDP profiles', () => {
    expect(getDesktopUiProfile('workbuddy')).toMatchObject({
      cdpPort: 9231,
      agentSelector: '.cr-agent',
      responseSelector: '.cr-markdown',
    });
    expect(getDesktopUiProfile('doubao')).toMatchObject({
      cdpPort: 9232,
      responseSelector:
        '[data-testid="receive_message"] .md-box-root',
    });
  });

  it('selects only the expected application page origin', () => {
    expect(
      matchDesktopUiPage('workbuddy', [
        {
          title: 'WorkBuddy',
          url: 'file:///D:/WorkBuddy/WorkBuddyAI/resources/app.asar/renderer/index.html',
        },
      ]),
    ).toMatchObject({ title: 'WorkBuddy' });
    expect(() =>
      matchDesktopUiPage('doubao', [
        {
          title: 'Other',
          url: 'https://example.com/chat',
        },
      ]),
    ).toThrow(/expected page/i);
  });
});
