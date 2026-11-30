import { describe, expect, it } from 'vitest';

import { resolveUserDataRoot } from './paths.js';

describe('resolveUserDataRoot', () => {
  it('uses an explicit environment override first', () => {
    expect(
      resolveUserDataRoot({
        override: 'E:\\CustomMADH',
        platform: 'win32',
        hasDriveD: true,
        localAppData: 'C:\\Users\\test\\AppData\\Local',
        appData: 'C:\\Users\\test\\AppData\\Roaming',
      }),
    ).toBe('E:\\CustomMADH');
  });

  it('prefers D drive data on Windows', () => {
    expect(
      resolveUserDataRoot({
        platform: 'win32',
        hasDriveD: true,
        localAppData: 'C:\\Users\\test\\AppData\\Local',
        appData: 'C:\\Users\\test\\AppData\\Roaming',
      }),
    ).toBe('D:\\MADH_Data\\V1.0');
  });

  it('falls back to LocalAppData when D drive is unavailable', () => {
    expect(
      resolveUserDataRoot({
        platform: 'win32',
        hasDriveD: false,
        localAppData: 'C:\\Users\\test\\AppData\\Local',
        appData: 'C:\\Users\\test\\AppData\\Roaming',
      }),
    ).toBe('C:\\Users\\test\\AppData\\Local\\MADH\\V1.0');
  });
});
