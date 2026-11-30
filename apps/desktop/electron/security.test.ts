import { describe, expect, it } from 'vitest';

import {
  DESKTOP_WEB_PREFERENCES,
  isAllowedServiceUrl,
} from './security.js';

describe('desktop security policy', () => {
  it('allows navigation only within the active service origin', () => {
    const origin = 'http://127.0.0.1:43123';

    expect(isAllowedServiceUrl(origin, `${origin}/`)).toBe(true);
    expect(isAllowedServiceUrl(origin, `${origin}/#/tasks`)).toBe(true);
    expect(isAllowedServiceUrl(origin, 'https://evil.example/')).toBe(false);
    expect(isAllowedServiceUrl(origin, 'http://127.0.0.1:43124/')).toBe(false);
  });

  it('keeps privileged renderer features disabled', () => {
    expect(DESKTOP_WEB_PREFERENCES).toMatchObject({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    });
  });
});
