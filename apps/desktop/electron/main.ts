import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  session,
} from 'electron';

import {
  DESKTOP_WEB_PREFERENCES,
  isAllowedServiceUrl,
} from './security.js';
import { ServiceSupervisor } from './service-supervisor.js';
import { resolveUserDataRoot } from './paths.js';

let mainWindow: BrowserWindow | null = null;
let supervisor: ServiceSupervisor | null = null;
let quitting = false;
const userDataRoot = resolveUserDataRoot({
  override: process.env.MADH_USER_DATA_DIR,
  platform: process.platform,
  hasDriveD: existsSync('D:\\'),
  localAppData: process.env.LOCALAPPDATA,
  appData: app.getPath('appData'),
});
mkdirSync(userDataRoot, { recursive: true });
app.setPath('userData', path.join(userDataRoot, 'electron'));

function serviceEntryPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'core', 'dist', 'main.js');
  }

  return path.resolve(
    app.getAppPath(),
    '..',
    '..',
    'services',
    'core',
    'dist',
    'main.js',
  );
}
function applyPermissionPolicy(): void {
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => {
      callback(false);
    },
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
}

function applyNavigationPolicy(serviceOrigin: string): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      if (!isAllowedServiceUrl(serviceOrigin, url)) {
        event.preventDefault();
      }
    });
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });
}

async function createMainWindow(serviceOrigin: string, bootstrapUrl: string) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 720,
    show: false,
    backgroundColor: '#f2f7ff',
    title: 'MADH',
    webPreferences: DESKTOP_WEB_PREFERENCES,
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedServiceUrl(serviceOrigin, url)) {
      event.preventDefault();
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(bootstrapUrl);
}

async function startApplication(): Promise<void> {
  Menu.setApplicationMenu(null);
  applyPermissionPolicy();

  const dataDirectory = path.join(userDataRoot, 'runtime');
  await mkdir(dataDirectory, { recursive: true });

  const bootstrapToken = randomBytes(32).toString('base64url');
  supervisor = new ServiceSupervisor({
    executablePath: process.execPath,
    serviceEntryPath: serviceEntryPath(),
    dataDirectory,
    uiDirectory: app.isPackaged
      ? path.join(process.resourcesPath, 'ui')
      : path.join(app.getAppPath(), 'dist', 'ui'),
    bootstrapToken,
    sandboxRunnerPath: app.isPackaged
      ? path.join(
          process.resourcesPath,
          'sandbox',
          'MadhSandboxRunner.exe',
        )
      : path.resolve(
          app.getAppPath(),
          '..',
          '..',
          'artifacts',
          'sandbox',
          'MadhSandboxRunner.exe',
        ),
    startupTimeoutMs: 10_000,
    electronRunAsNode: true,
  });

  const ready = await supervisor.start();
  const serviceOrigin = `http://127.0.0.1:${ready.port}`;
  applyNavigationPolicy(serviceOrigin);
  await createMainWindow(serviceOrigin, supervisor.bootstrapUrl);
}

const ownsInstanceLock = app.requestSingleInstanceLock();
if (!ownsInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(startApplication).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox('MADH could not start', message);
    app.quit();
  });

  app.on('before-quit', (event) => {
    if (quitting) {
      return;
    }

    event.preventDefault();
    quitting = true;
    void supervisor?.stop().finally(() => app.quit());
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
