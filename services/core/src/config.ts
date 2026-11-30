import path from 'node:path';

export interface AppPaths {
  dataDirectory: string;
  configDirectory: string;
  cacheDirectory: string;
  logDirectory: string;
}

export function resolveAppPaths(baseDirectory: string): AppPaths {
  const normalizedBase = path.resolve(baseDirectory);

  return {
    dataDirectory: path.join(normalizedBase, 'data'),
    configDirectory: path.join(normalizedBase, 'config'),
    cacheDirectory: path.join(normalizedBase, 'cache'),
    logDirectory: path.join(normalizedBase, 'logs'),
  };
}
