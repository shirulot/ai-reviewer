/**
 * Electron 桌面端安全主进程入口（ADR-003 & P0-06 安全加固）
 * - nodeIntegration: false, contextIsolation: true, sandbox: true
 * - 严格 CSP 响应头与导航/弹窗拦截
 * - 独立 SQLite DB Worker 隔离耗时持久化 IO
 */
import path from 'node:path';
import { app, BrowserWindow, safeStorage, session } from 'electron';
import { createElectronSafeStorageBackend } from '@adapters/llm/credentialStore';
import { ReviewAppService } from '@adapters/service/reviewAppService';
import { registerIpcHandlers } from './ipcHandlers';

let mainWindow: BrowserWindow | null = null;
let reviewService: ReviewAppService | null = null;

const useBuiltRenderer = process.env.AI_REVIEW_USE_BUILT === '1' || app.isPackaged;
const isDev = !useBuiltRenderer;
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5173';

function installSecurityPolicies(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const csp = isDev
      ? "default-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173; script-src 'self' 'unsafe-inline' http://127.0.0.1:5173; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173; object-src 'none'; base-uri 'self'; frame-ancestors 'none';"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';";

    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, '..', 'preload', 'index.cjs');
  const isMac = process.platform === 'darwin';
  const windowIconPath = path.resolve(
    __dirname,
    '..',
    '..',
    'build',
    process.platform === 'win32' ? 'icon.ico' : 'icon.png',
  );

  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 720,
    title: 'AI Review Desktop — 区片可视化代码审查工作台',
    backgroundColor: '#0e1116',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {
          autoHideMenuBar: true,
          icon: windowIconPath,
        }),
    show: false,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  if (!isMac) {
    // Windows / Linux 隐藏传统顶部 File/Edit 菜单条，保持审阅台界面干净聚焦
    win.setMenuBarVisibility(false);
  }

  // 禁止页面跳出或打开外部未授权弹窗
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedDev = isDev && targetUrl.startsWith(DEV_SERVER_URL);
    if (!allowedDev) {
      event.preventDefault();
    }
  });

  win.once('ready-to-show', () => {
    // 自动化验收模式不显示/不抢焦点；常规运行正常呈现窗口
    if (process.env.AI_REVIEW_HIDE_WINDOW === '1') {
      return;
    }
    if (process.env.AI_REVIEW_NO_FOCUS === '1') {
      win.showInactive();
    } else {
      win.show();
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  if (useBuiltRenderer) {
    const indexHtml = path.resolve(__dirname, '..', '..', 'dist', 'renderer', 'index.html');
    void win.loadFile(indexHtml);
  } else {
    void win.loadURL(DEV_SERVER_URL);
  }

  return win;
}

function resolveWorkerPath(fileName: string): string {
  const raw = path.join(__dirname, '..', 'workers', fileName);
  // Node worker_threads 无法直接加载 app.asar 归档内脚本，打包后走 asarUnpack 解包路径
  const asarSegment = `${path.sep}app.asar${path.sep}`;
  const unpackedSegment = `${path.sep}app.asar.unpacked${path.sep}`;
  return app.isPackaged ? raw.replace(asarSegment, unpackedSegment) : raw;
}

async function bootstrap(): Promise<void> {
  installSecurityPolicies();

  const userDataDir = path.join(app.getPath('userData'), 'ai-review-store');
  const workerScriptPath = resolveWorkerPath('dbWorker.cjs');
  const analysisWorkerScriptPath = resolveWorkerPath('analysisWorker.cjs');

  reviewService = new ReviewAppService({
    userDataDir,
    workerScriptPath,
    analysisWorkerScriptPath,
    cryptoBackend: createElectronSafeStorageBackend(safeStorage),
  });

  registerIpcHandlers({
    service: reviewService,
    getMainWindow: () => mainWindow,
  });

  mainWindow = createMainWindow();
}

if (process.env.AI_REVIEW_HIDE_WINDOW === '1' && app.dock) {
  app.dock.hide();
}

app.whenReady().then(() => {
  void bootstrap();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (reviewService) {
    void reviewService.close();
    reviewService = null;
  }
});
