import { app, BrowserWindow, crashReporter, dialog, session } from 'electron';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from './server.mjs';

let server;
let mainWindow;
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
  if (!server) {
    const dataDir = process.env.PURCHASEPILOT_DATA_DIR || join(app.getPath('userData'), 'storage');
    server = await startServer({ port: 0, dataDir });
  }
  const origin = `http://127.0.0.1:${server.address().port}`;
  const uiSession = session.defaultSession;
  const fromApp = value => {
    try { return new URL(value).origin === origin; }
    catch { return false; }
  };

  uiSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
    permission === 'media' && details.mediaType === 'video' && fromApp(requestingOrigin));
  uiSession.setPermissionRequestHandler((_contents, permission, reply, details) =>
    reply(permission === 'media' && details.isMainFrame &&
      fromApp(details.requestingUrl) && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video'));

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 480,
    minHeight: 600,
    autoHideMenuBar: true,
    show: false,
    title: 'PurchasePilot',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, plugins: true },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const window = mainWindow;
  window.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    recordEvent('renderer-exit', { reason, exitCode });
    if (quitting || reason === 'clean-exit' || window.isDestroyed()) return;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'error', title: 'PurchasePilot', message: 'The PurchasePilot window stopped responding.',
      detail: 'You can reopen your dashboard. Unsaved edits may have been lost.',
      buttons: ['Reopen dashboard', 'Close PurchasePilot'], cancelId: 1
    });
    if (choice === 1) app.quit();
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
  await Promise.all([window.loadURL(origin), readyToShow]);
  if (!window.isDestroyed() && !quitting) {
    window.show();
    recordEvent('window-shown');
  }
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
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => server?.close());
  app.whenReady().then(openWindow).catch(error => {
    recordEvent('startup-failed', { code: error.code });
    dialog.showErrorBox('Could not open PurchasePilot', error.message);
    app.quit();
  });
}
