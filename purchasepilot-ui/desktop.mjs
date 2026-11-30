import { app, BrowserWindow, dialog, session } from 'electron';
import { join } from 'node:path';
import { startServer } from './server.mjs';

let server;
let mainWindow;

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
    title: 'PurchasePilot',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, plugins: true },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!fromApp(url)) event.preventDefault();
  });
  mainWindow.on('closed', () => { mainWindow = undefined; });
  await mainWindow.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => server?.close());
  app.whenReady().then(openWindow).catch(error => {
    dialog.showErrorBox('Could not open PurchasePilot', error.message);
    app.quit();
  });
}
