import path from 'node:path';

export interface UserDataRootOptions {
  override?: string | undefined;
  platform: NodeJS.Platform;
  hasDriveD: boolean;
  localAppData?: string | undefined;
  appData?: string | undefined;
}

export function resolveUserDataRoot(options: UserDataRootOptions): string {
  if (options.override?.trim()) {
    return path.resolve(options.override.trim());
  }

  if (options.platform === 'win32' && options.hasDriveD) {
    return path.win32.join('D:\\', 'MADH_Data', 'V1.0');
  }

  const base =
    options.platform === 'win32'
      ? (options.localAppData ?? options.appData)
      : options.appData;
  if (!base) {
    throw new Error('a user data base directory is required');
  }

  return path.join(base, 'MADH', 'V1.0');
}
