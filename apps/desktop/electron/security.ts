export const DESKTOP_WEB_PREFERENCES = Object.freeze({
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: false,
});

export function isAllowedServiceUrl(
  serviceOrigin: string,
  candidateUrl: string,
): boolean {
  try {
    const service = new URL(serviceOrigin);
    const candidate = new URL(candidateUrl);
    return (
      service.protocol === 'http:' &&
      service.hostname === '127.0.0.1' &&
      candidate.origin === service.origin
    );
  } catch {
    return false;
  }
}
