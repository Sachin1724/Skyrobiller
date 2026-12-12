import { app, BrowserWindow, Menu, ipcMain, dialog, shell, nativeTheme, safeStorage } from 'electron';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { execSync } from 'child_process';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { initDatabase, queryDb, executeDb, batchDb, saveDatabase, backupDatabase, restoreDatabase, previewBackup } from './db';
import { getBackupStatus, runAutoBackup, writeBackupSettings, type BackupSettings } from './backup';
import { logError, logFilePath, installCrashLogging } from './log';
import { buildMenu } from './menu';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater; // CommonJS package, imported by default in this ES module
import type { DeviceInfo } from '../../src/types/electron';

// The bundle is an ES module ("type": "module"), which has no __dirname
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Set app identity
process.env.APP_ROOT = path.join(__dirname, '..');
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron');
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');

process.env.VITE_PUBLIC = app.isPackaged ? RENDERER_DIST : path.join(process.env.APP_ROOT, 'public');

let win: BrowserWindow | null = null;

const preload = path.join(__dirname, 'preload.cjs');
const devServerUrl = process.env.VITE_DEV_SERVER_URL;
// Some Windows graphics drivers repaint hovered regions in wrong colours with GPU drawing; a billing UI needs no GPU
app.disableHardwareAcceleration();
const iconPath = path.join(process.env.APP_ROOT, 'resources', 'icon.png'); // dev only; the installed app takes its icon from the exe

// Window size and position are remembered between runs
const windowStatePath = () => path.join(app.getPath('userData'), 'window-state.json');
function readWindowState(): { bounds?: Electron.Rectangle; maximized?: boolean } {
  try {
    return JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
  } catch {
    return {}; // first run, or unreadable file: use defaults
  }
}

async function createWindow() {
  const state = readWindowState();
  win = new BrowserWindow({
    title: 'Skyro Biller',
    width: 1360,
    height: 860,
    ...state.bounds,
    minWidth: 1024,
    minHeight: 700,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3', // matches --bg in src/index.css
    show: true, // Make visible immediately on desktop
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  });
  if (state.maximized) win.maximize();

  // Closing: remember the window, then let the renderer save any open draft before the window goes away
  let readyToClose = false;
  win.on('close', (e) => {
    if (!win) return;
    fs.writeFileSync(windowStatePath(), JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
    if (readyToClose) return;
    e.preventDefault();
    readyToClose = true;
    win.webContents.send('menu', 'flush-and-close');
    setTimeout(() => win?.destroy(), 1500); // never hang on close if the renderer does not answer
  });
  win.on('closed', () => { win = null; });

  if (devServerUrl) {
    win.loadURL(devServerUrl);
  } else if (fs.existsSync(path.join(RENDERER_DIST, 'index.html'))) {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'));
  } else if (!app.isPackaged) {
    win.loadURL('http://localhost:5173');
  } else {
    logError('startup', 'Production bundle index.html not found');
  }
}

ipcMain.handle('app:closeReady', () => {
  win?.destroy();
});

// Light, dark, or follow Windows. The CSS uses prefers-color-scheme, which follows this setting.
ipcMain.handle('theme:set', (_event, theme: 'light' | 'dark' | 'system') => {
  if (!['light', 'dark', 'system'].includes(theme)) return;
  nativeTheme.themeSource = theme;
  const menuItem = Menu.getApplicationMenu()?.getMenuItemById(`theme-${theme}`);
  if (menuItem) menuItem.checked = true;
});

// Device Info handler
ipcMain.handle('device:getInfo', (): DeviceInfo => {
  let mid = 'UNKNOWN-DEVICE';
  try {
    if (process.platform === 'win32') {
      const output = execSync('REG QUERY HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography /v MachineGuid', { encoding: 'utf8' });
      const match = output.match(/REG_SZ\s+([a-f0-9-]+)/i);
      if (match && match[1]) {
        mid = crypto.createHash('sha256').update(match[1].trim()).digest('hex');
      }
    } else {
      mid = crypto.createHash('sha256').update(os.hostname() + os.platform() + os.arch()).digest('hex');
    }
  } catch {
    mid = crypto.createHash('sha256').update(os.hostname() + '-' + os.platform()).digest('hex');
  }

  return {
    machineId: mid,
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    appVersion: app.getVersion(),
  };
});

// Database IPC handlers
ipcMain.handle('db:query', (_event, { sql, params }) => {
  return queryDb(sql, params);
});

ipcMain.handle('db:execute', (_event, { sql, params }) => {
  return executeDb(sql, params);
});

ipcMain.handle('db:batch', (_event, statements) => {
  return batchDb(statements);
});

const backupFilters = [{ name: 'Skyro Biller Backup', extensions: ['db'] }];

ipcMain.handle('db:backup', async () => {
  const { filePath } = await dialog.showSaveDialog({
    title: 'Save Backup',
    defaultPath: `skyro-backup-${new Date().toISOString().slice(0, 10)}.db`,
    filters: backupFilters,
  });
  if (!filePath) return { success: false, error: 'Cancelled' };
  return { ...backupDatabase(filePath), filePath };
});

let lastPickedRestorePath: string | null = null;

// Restore is two steps so the user sees what they are about to load: pick a file (returns a preview), then apply it
ipcMain.handle('db:restorePick', async (_event, startIn?: string) => {
  const { filePaths } = await dialog.showOpenDialog({
    title: 'Restore Backup', properties: ['openFile'], filters: backupFilters,
    defaultPath: startIn || getBackupStatus().effectiveFolder,
  });
  if (!filePaths[0]) return { success: false, error: 'Cancelled' };
  lastPickedRestorePath = filePaths[0];
  return { ...(await previewBackup(filePaths[0])), filePath: filePaths[0] };
});

ipcMain.handle('db:restoreApply', async (_event, filePath: string) => {
  // Bind restoreApply strictly to the file picked via dialog
  if (!lastPickedRestorePath || filePath !== lastPickedRestorePath) {
    return { success: false, error: 'Selected file path does not match the picked backup file' };
  }
  // The current data is kept beside the database as .before-restore, so a wrong restore can be undone.
  // Today's automatic backup is left alone: the user may be restoring from that very file.
  const result = await restoreDatabase(filePath);
  if (result.success) {
    lastPickedRestorePath = null;
    win?.reload(); // every screen re-reads from the restored database
  }
  return result;
});

ipcMain.handle('backup:status', () => getBackupStatus());
ipcMain.handle('backup:set', (_event, change: Partial<BackupSettings>) => {
  writeBackupSettings(change);
  return runAutoBackup();
});
ipcMain.handle('backup:runNow', () => runAutoBackup(true));
ipcMain.handle('backup:chooseFolder', async () => {
  const { filePaths } = await dialog.showOpenDialog({ title: 'Choose Backup Folder', properties: ['openDirectory', 'createDirectory'] });
  if (!filePaths[0]) return getBackupStatus();
  writeBackupSettings({ folder: filePaths[0] });
  return runAutoBackup();
});

// WhatsApp and mail links only; anything else the renderer asks for is refused
ipcMain.handle('shell:openLink', (_event, url: string) => {
  if (!/^(https:\/\/wa\.me\/|mailto:)/.test(String(url))) return false;
  shell.openExternal(url);
  return true;
});

// The cloud login: the backend address and this computer's terminal token, encrypted with the OS (DPAPI on Windows).
// Only this process ever reads it. The renderer asks for /biller/* calls and gets the answer; it never sees the token.
const loginPath = () => path.join(app.getPath('userData'), 'cloud-terminal.bin');
let login: { url: string; token: string } | null | undefined; // undefined = not read yet

const readLogin = (): { url: string; token: string } | null => {
  if (login !== undefined) return login;
  try {
    const v = JSON.parse(safeStorage.decryptString(fs.readFileSync(loginPath())));
    login = typeof v?.url === 'string' && typeof v?.token === 'string' ? v : null;
  } catch { login = null; }
  return login ?? null;
};
const clearLogin = () => { login = null; fs.rmSync(loginPath(), { force: true }); };

// https only; plain http is for the backend on this computer while developing
function cloudBase(raw: string): URL {
  const url = new URL(String(raw));
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('The billing server address must start with https://');
  return url;
}

type CloudReply = { status: number; data?: any; error?: string }; // status 0 = could not reach the server
async function cloudRequest(base: URL, apiPath: string, method: string, body: unknown, token?: string): Promise<CloudReply> {
  try {
    const url = new URL(apiPath, base);
    // Only the counter API, only on the address from the setup code
    if (url.origin !== base.origin || !url.pathname.startsWith('/biller/') || url.pathname.includes('..')) throw new Error('Bad billing request');
    const res = await fetch(url, {
      method: method === 'POST' ? 'POST' : 'GET',
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
      redirect: 'error', // the token goes to the setup code's address only, never to wherever a redirect points
    });
    const data = await res.json().catch(() => undefined);
    return res.ok ? { status: res.status, data } : { status: res.status, error: typeof data?.message === 'string' ? data.message : `The billing server replied ${res.status}` };
  } catch (e: any) {
    return { status: 0, error: e?.cause?.code === 'ECONNREFUSED' ? 'Cannot reach the billing server. Is the backend running?' : 'Cannot reach the billing server. Check the internet connection.' };
  }
}

ipcMain.handle('cloud:hasLogin', () => !!readLogin());
ipcMain.handle('cloud:clearLogin', () => { clearLogin(); });
ipcMain.handle('cloud:fetch', (_event, { path: apiPath, method, body }: { path: string; method?: string; body?: unknown }): Promise<CloudReply> | CloudReply => {
  const l = readLogin();
  if (!l) return { status: 401, error: 'This computer is not set up for cloud billing.' };
  return cloudRequest(new URL(l.url), String(apiPath), method ?? 'GET', body, l.token);
});
// Redeems the setup code. The token in the answer is stored here and dropped from the reply.
ipcMain.handle('cloud:setup', async (_event, { url, body }: { url: string; body: unknown }): Promise<CloudReply> => {
  let base: URL;
  try { base = cloudBase(url); } catch (e: any) { return { status: 400, error: e.message }; }
  const reply = await cloudRequest(base, '/biller/setup', 'POST', body);
  if (reply.status !== 200 || typeof reply.data?.token !== 'string') return reply;
  if (!safeStorage.isEncryptionAvailable()) return { status: 400, error: 'This computer cannot store the login safely. Ask the owner to reset it, then try again on a Windows account that can.' };
  try {
    fs.writeFileSync(loginPath(), safeStorage.encryptString(JSON.stringify({ url: base.origin, token: reply.data.token })));
  } catch { return { status: 400, error: 'The login could not be saved on this computer. Try again.' }; }
  login = { url: base.origin, token: reply.data.token };
  return { status: 200, data: { terminal: reply.data.terminal } };
});

ipcMain.handle('log:error', (_event, where: string, message: string) => logError(`renderer ${where}`, message));
ipcMain.handle('log:export', async () => {
  const { filePath } = await dialog.showSaveDialog({
    title: 'Export Logs', defaultPath: `skyro-logs-${new Date().toISOString().slice(0, 10)}.txt`, filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (!filePath) return { success: false, error: 'Cancelled' };
  const info = `Skyro Biller ${app.getVersion()} · Electron ${process.versions.electron} · ${os.platform()} ${os.release()} · ${os.hostname()}\n\n`;
  fs.writeFileSync(filePath, info + (fs.existsSync(logFilePath()) ? fs.readFileSync(logFilePath(), 'utf8') : 'No errors logged.\n'));
  return { success: true, filePath };
});

ipcMain.handle('db:save', () => {
  const success = saveDatabase();
  return { success };
});

// Loads document HTML into a hidden window, ready to print or turn into a PDF.
// Loaded from a temp file, not a data: URL: an embedded logo can push the page past Chromium's 2 MB URL limit.
async function loadDocumentWindow(htmlContent: string, measure = false): Promise<BrowserWindow> {
  const printWin = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // Only to measure a receipt's height from here; the document's own CSP (default-src 'none') still blocks any script inside it
      javascript: measure,
    },
  });
  const htmlPath = path.join(app.getPath('temp'), `skyro-print-${crypto.randomUUID()}.html`);
  fs.writeFileSync(htmlPath, htmlContent);
  try {
    await printWin.loadFile(htmlPath);
  } finally {
    fs.rmSync(htmlPath, { force: true });
  }
  return printWin;
}

// PDF Generation
ipcMain.handle('pdf:generate', async (_event, { htmlContent, title }) => {
  try {
    const printWin = await loadDocumentWindow(htmlContent);
    const pdfBuffer = await printWin.webContents.printToPDF({
      pageSize: 'A4',
      preferCSSPageSize: true, // the 80mm receipt look sets its own @page size
      printBackground: true,
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });
    printWin.close();

    const { filePath } = await dialog.showSaveDialog({
      title: `Save ${title}`,
      defaultPath: `${title.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
    });

    if (filePath) {
      fs.writeFileSync(filePath, pdfBuffer);
      shell.openPath(filePath); // opens in the default PDF viewer
      return { success: true, filePath };
    }
    return { success: false, error: 'Cancelled by user' };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

// Installed printers, for the in-app picker (the Windows 11 print dialog shows no preview for desktop apps)
ipcMain.handle('pdf:printers', async (event) =>
  (await event.sender.getPrintersAsync()).map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: p.isDefault })));

// Prints a document. `silent` goes straight to `deviceName` (or the Windows default when there is none); otherwise the Windows dialog opens.
// `paperMm` sizes the page to the receipt's own length (80mm roll printers).
async function printOne({ htmlContent, deviceName, silent, copies, paperMm }: { htmlContent: string; deviceName?: string; silent?: boolean; copies?: number; paperMm?: number }) {
  const printWin = await loadDocumentWindow(htmlContent, !!paperMm);
  try {
    const sized = paperMm
      ? { pageSize: { width: paperMm * 1000, height: Math.ceil((await printWin.webContents.executeJavaScript('document.documentElement.scrollHeight') as number) * 264.583) + 6000 }, margins: { marginType: 'none' as const } }
      : {};
    return await new Promise<{ success: boolean; error?: string }>((resolve) => {
      printWin.webContents.print({ printBackground: true, silent: silent ?? !!deviceName, deviceName: deviceName || undefined, copies: copies || 1, ...sized }, (success, reason) => {
        resolve(success || reason === 'cancelled' ? { success: true } : { success: false, error: reason });
      });
    });
  } finally {
    printWin.close();
  }
}

// Jobs for one printer run one after another; different printers run side by side. This is what lets several profiles
// (or several people at one computer) print at the same moment without jobs getting mixed up or dropped.
const printQueues = new Map<string, Promise<unknown>>();
ipcMain.handle('pdf:print', (_event, options) => {
  const key = options.deviceName || (options.silent ? '__default__' : '__dialog__');
  const run = () => printOne(options).catch((err: any) => ({ success: false, error: err.message }));
  const next = (printQueues.get(key) ?? Promise.resolve()).then(run);
  printQueues.set(key, next);
  return next;
});

// Updates come from GitHub Releases (see "publish" in electron-builder.yml). Only an installed build can update:
// the portable exe and a dev run cannot, and say so.
ipcMain.handle('update:install', () => { saveDatabase(); runAutoBackup(true); autoUpdater.quitAndInstall(); });
function checkForUpdates(manual: boolean) {
  if (!app.isPackaged) {
    if (manual) dialog.showMessageBox({ type: 'info', title: 'Check for Updates', message: 'Updates work in the installed app.', detail: `This is a development run of ${app.getVersion()}.` });
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.removeAllListeners();
  // The renderer shows the update card (alert, progress ring, restart); only the "latest" and error answers to a manual check are dialogs
  const tell = (msg: { state: 'available' | 'progress' | 'ready'; version?: string; percent?: number }) => win?.webContents.send('update', msg);
  autoUpdater.on('update-available', (info) => tell({ state: 'available', version: info.version }));
  autoUpdater.on('download-progress', (p) => tell({ state: 'progress', percent: Math.round(p.percent) }));
  autoUpdater.on('update-not-available', () => { if (manual) dialog.showMessageBox({ type: 'info', title: 'Check for Updates', message: `You have the latest version (${app.getVersion()}).` }); });
  autoUpdater.on('error', (err) => { logError('updater', err); if (manual) dialog.showMessageBox({ type: 'warning', title: 'Check for Updates', message: 'Could not check for updates.', detail: 'Check your internet connection and try again.' }); });
  autoUpdater.on('update-downloaded', (info) => { tell({ state: 'ready', version: info.version }); });
  autoUpdater.checkForUpdates().catch((err) => logError('updater', err));
}

function installMenu() {
  Menu.setApplicationMenu(buildMenu({
    send: (action) => win?.webContents.send('menu', action),
    checkForUpdates: () => checkForUpdates(true),
    openDataFolder: () => shell.openPath(path.join(app.getPath('userData'), 'data')),
    about: () => dialog.showMessageBox({
      type: 'info',
      title: 'About Skyro Biller',
      message: `Skyro Biller ${app.getVersion()}`,
      detail: `Billing and invoicing for UAV parts.\n\nData folder: ${path.join(app.getPath('userData'), 'data')}\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
    }),
  }));
}

// Only one copy of the app may run: two would each hold their own copy of the database in memory and overwrite each other
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    try {
      installCrashLogging();
      await initDatabase();
      runAutoBackup();
      setInterval(() => runAutoBackup(), 60 * 60 * 1000); // catches the day rolling over while the app stays open
      installMenu();
      await createWindow();
      setTimeout(() => checkForUpdates(false), 8000); // quietly, a few seconds after start
    } catch (err: any) {
      console.error('Startup error:', err);
      dialog.showErrorBox('Skyro Biller could not start', err.message);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    saveDatabase();
    runAutoBackup(true); // end of day: today's backup holds the latest data
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
