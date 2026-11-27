import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import { appendFileSync, mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Capabilities } from './capabilities.js';
import { DesktopHost } from './host.js';
import type { FailureKind } from '@radar/contracts';
import { registerIpc, trustedDocument } from './ipc.js';

const dev = process.argv.includes('--radar-dev') && !app.isPackaged;
const smoke = process.argv.includes('--test-smoke');
const html = fileURLToPath(new URL('../renderer/index.html', import.meta.url));
const page = dev ? 'http://localhost:5199/' : pathToFileURL(html).href;
let window: BrowserWindow | null = null;
let host: DesktopHost | undefined,
  quitting = false,
  finished = false;

async function start() {
  await app.whenReady();
  const data = app.getPath('userData');
  app.setAppLogsPath(join(data, 'logs'));
  mkdirSync(app.getPath('logs'), { recursive: true });
  const sessionLog = join(app.getPath('logs'), 'main.jsonl');
  const log = (kind: string, id: string, category?: FailureKind) => {
    try {
      appendFileSync(sessionLog, JSON.stringify({ kind, id, category }) + '\n', { mode: 0o600 });
    } catch {
      /* Logging must not interrupt shutdown or event delivery. */
    }
  };
  host = new DesktopHost({
    data,
    excluded: [
      tmpdir(),
      process.env.TEMP,
      process.env.TMP,
      app.getAppPath(),
      app.isPackaged ? dirname(process.execPath) : resolve(app.getAppPath(), '../..'),
    ].filter((p): p is string => !!p),
    capabilities: new Capabilities(data),
    external: (url) => shell.openExternal(url),
    log,
    choose: async (create) => {
      const result = await dialog.showOpenDialog(window!, {
        title: create ? '选择空目录新建工作区' : '打开工作区',
        properties: ['openDirectory', ...(create ? ['createDirectory' as const] : [])],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  });
  await host.restore();
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  ses.setPermissionCheckHandler(() => false);
  if (dev) {
    // Vite loads modules from self and connects its HMR websocket to this fixed port.
    ses.webRequest.onHeadersReceived((details, done) => {
      if (new URL(details.url).origin !== new URL(page).origin) return done({});
      done({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws://localhost:5199",
          ],
        },
      });
    });
  }
  const win = new BrowserWindow({
    width: 1300,
    height: 850,
    show: false,
    webPreferences: {
      preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
    },
  });
  window = win;
  if (!smoke) {
    win.once('ready-to-show', () => {
      win.show();
      win.focus();
    });
  }
  const contents = win.webContents;
  const cleanup = registerIpc(ipcMain, host, page, (sender) => sender === contents);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => {
    if (!trustedDocument(event.url, page)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    if (!trustedDocument(event.url, page)) event.preventDefault();
  });
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !trustedDocument(event.url, page)) event.preventDefault();
  });
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) cleanup(contents);
  });
  contents.on('did-navigate', () => cleanup(contents));
  contents.on('render-process-gone', () => cleanup(contents));
  contents.once('destroyed', () => cleanup(contents));
  win.once('closed', () => {
    window = null;
  });
  if (dev) await win.loadURL(page);
  else await win.loadFile(html);
  if (smoke) {
    if ((await contents.executeJavaScript('window.radar.getWorkspace()')) !== null)
      throw new Error('Expected empty smoke profile');
    const deadline = Date.now() + 5000;
    while (
      !(await contents.executeJavaScript("!!document.querySelector('#root')?.firstElementChild"))
    ) {
      if (Date.now() >= deadline) throw new Error('Renderer did not mount');
      await delay(50);
    }
    console.log('RADAR_RENDERER_READY');
    app.quit();
  }
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  if (dev && process.connected) {
    process.once('disconnect', () => app.quit());
    process.on('message', (message) => {
      if (message === 'quit') app.quit();
    });
  }
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (finished || !host) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void host.close().then(
      () => {
        finished = true;
        app.quit();
      },
      () => app.exit(1),
    );
  });
  void start().catch(async () => {
    console.error('桌面应用启动失败');
    await host?.close().catch(() => {});
    app.exit(1);
  });
}
