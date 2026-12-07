import { app, BrowserWindow, crashReporter, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { startServer } from './server.mjs';
import { gmailAutoGuideUrl, gmailInstallUrl } from './gmail-config.mjs';
import { CARD_BENEFITS_LINKS } from './dist/card-benefits-data.js';

let server;
let mainWindow;
let startupWindow;
let quitting = false;

function recordEvent(event, details = {}) {
  try {
    const directory = app.getPath('userData');
    mkdirSync(directory, { recursive: true });
    const file = join(directory, 'desktop-events.log');
    if (statSync(file, { throwIfNoEntry: false })?.size > 256 * 1024) {
      renameSync(file, file + '.previous');
    }
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), pid: process.pid, event, ...details }) + '\n');
  } catch { /* Logging must not interrupt the desktop app. */ }
}

async function openWindow() {
  const dist = join(app.getAppPath(), 'dist');
  const icon = join(dist, 'purchasepilot.ico');
  const splash = new BrowserWindow({
    width: 420, height: 240, center: true, frame: false, show: false,
    resizable: false, movable: false, backgroundColor: '#086963',
    title: 'Starting PurchasePilot', icon,
    webPreferences: {
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      preload: join(dist, 'startup-preload.cjs'),
    },
  });
  startupWindow = splash;
  splash.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  splash.webContents.on('will-navigate', event => event.preventDefault());
  const controlSplash = (event, action) => {
    if (event.sender !== splash.webContents) return;
    if (action === 'minimize') splash.minimize();
    if (action === 'close') app.quit();
  };
  ipcMain.on('startup-window-action', controlSplash);
  let handedOff = false;
  splash.once('closed', () => {
    startupWindow = undefined;
    ipcMain.removeListener('startup-window-action', controlSplash);
    if (!handedOff && !quitting) app.quit();
  });
  await splash.loadFile(join(dist, 'startup.html'));
  if (splash.isDestroyed() || quitting) return;
  splash.show();
  recordEvent('splash-shown');
  const minimumSplashTime = wait(850);
  if (!server) {
    const dataDir = process.env.PURCHASEPILOT_DATA_DIR || join(app.getPath('userData'), 'storage');
    const deviceStorage = process.platform === 'win32'
      ? {
        encrypt: value => safeStorage.encryptStringAsync(value).catch(() => safeStorage.encryptString(value)),
        decrypt: value => safeStorage.decryptStringAsync(value)
          .then(result => result.result).catch(() => safeStorage.decryptString(value)),
      }
      : undefined;
    server = await startServer({
      port: 0, dataDir, deviceStorage, openEmailFolder: path => shell.openPath(path),
      gmailAuto: { openAuthorization: url => shell.openExternal(url) },
      gmailDemo: {
        downloads: app.getPath('downloads'),
        extension: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'gmail-demo-extension'),
      },
    });
  }
  if (splash.isDestroyed() || quitting) return;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const uiSession = session.defaultSession;
  const fromApp = value => {
    try { return new URL(value).origin === origin; }
    catch { return false; }
  };

  const allowedMediaType = type => type === 'video' || type === 'audio';
  uiSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
    permission === 'media' && allowedMediaType(details.mediaType) && fromApp(requestingOrigin));
  uiSession.setPermissionRequestHandler((_contents, permission, reply, details) =>
    reply(permission === 'media' && details.isMainFrame &&
      fromApp(details.requestingUrl) && details.mediaTypes?.length === 1 && allowedMediaType(details.mediaTypes[0])));

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 480,
    minHeight: 600,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#f5f7fa',
    title: 'PurchasePilot',
    icon,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, plugins: true },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (CARD_BENEFITS_LINKS.has(url) || url === gmailAutoGuideUrl ||
        (url === gmailInstallUrl && url.startsWith('https://workspace.google.com/marketplace/'))) {
      void shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  const window = mainWindow;
  window.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    recordEvent('renderer-exit', { reason, exitCode });
    if (quitting || reason === 'clean-exit' || window.isDestroyed()) return;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'error', title: 'PurchasePilot', message: 'The PurchasePilot window stopped responding.',
      detail: 'You can reopen your dashboard. Unsaved edits may have been lost.',
      buttons: ['Reopen dashboard', 'Close PurchasePilot'], cancelId: 1
    });
    if (choice === 1 || !origin) app.quit();
    else window.loadURL(origin).catch(error => recordEvent('recovery-load-failed', { code: error.code }));
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!fromApp(url)) event.preventDefault();
  });
  window.on('closed', () => {
    recordEvent('window-closed');
    mainWindow = undefined;
  });
  const readyToShow = new Promise(resolve => {
    window.once('ready-to-show', resolve);
    window.once('closed', resolve);
  });
  const loaded = window.loadURL(origin).then(() => window.webContents.executeJavaScript(`
    new Promise(resolve => {
      if (document.documentElement.hasAttribute('data-app-ready')) resolve();
      else {
        const timeout = setTimeout(resolve, 15000);
        window.addEventListener('purchasepilot-ready', () => {
          clearTimeout(timeout);
          resolve();
        }, { once: true });
      }
    })
  `));
  await Promise.all([loaded, readyToShow, minimumSplashTime]);
  if (window.isDestroyed() || quitting) return;
  handedOff = true;
  if (splash.isMinimized()) {
    window.showInactive();
    window.minimize();
  } else window.show();
  if (!splash.isDestroyed()) splash.close();
  recordEvent('window-shown');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  crashReporter.start({ uploadToServer: false });
  recordEvent('start');
  app.on('child-process-gone', (_event, { type, reason, exitCode }) =>
    recordEvent('child-exit', { type, reason, exitCode }));
  app.on('before-quit', () => { quitting = true; });
  app.on('quit', (_event, exitCode) => recordEvent('quit', { exitCode }));
  app.on('second-instance', () => {
    recordEvent('second-instance');
    const active = startupWindow || mainWindow;
    if (active?.isMinimized()) active.restore();
    active?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    if (!server) return;
    try { server.saveVerificationForShutdown(); }
    catch (error) { recordEvent('verification-save-failed', { code: error.code }); }
    server.close();
  });
  app.whenReady().then(openWindow).catch(error => {
    if (quitting) return;
    recordEvent('startup-failed', { code: error.code });
    dialog.showErrorBox('Could not open PurchasePilot', error.message);
    app.quit();
  });
}
