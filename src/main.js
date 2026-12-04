const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  session,
  shell,
  systemPreferences,
} = require('electron');

const DEFAULT_SERVER_URL = (process.env.SHOPEEOPS_URL || 'https://kho.fstack.asia').replace(
  /\/+$/,
  '',
);
const PARTITION = 'persist:shopeeops';
const TRUSTED_EMBED_HOSTS = new Set(['ecommerce.fstack.asia', 'kho.fstack.asia']);
const ALLOWED_PERMISSIONS = new Set([
  'media',
  'mediaKeySystem',
  'audioCapture',
  'videoCapture',
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
  'notifications',
  'display-capture',
  'window-management',
]);

let mainWindow = null;
let settingsWindow = null;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // Ignore filesystem errors on exit
  }
}

function normalizeServerUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return DEFAULT_SERVER_URL;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return DEFAULT_SERVER_URL;
  }
}

function getServerUrl() {
  if (process.env.SHOPEEOPS_URL) {
    return normalizeServerUrl(process.env.SHOPEEOPS_URL);
  }
  const cfg = readJsonSafe(getConfigPath(), {});
  return normalizeServerUrl(cfg.serverUrl || DEFAULT_SERVER_URL);
}

function saveServerUrl(url) {
  const normalized = normalizeServerUrl(url);
  const cfg = readJsonSafe(getConfigPath(), {});
  cfg.serverUrl = normalized;
  writeJsonSafe(getConfigPath(), cfg);
  return normalized;
}

function isTrustedOrigin(targetUrl) {
  try {
    const target = new URL(targetUrl);
    const server = new URL(getServerUrl());
    if (target.origin === server.origin) return true;
    if (TRUSTED_EMBED_HOSTS.has(target.hostname)) return true;
    if (target.hostname === 'localhost' || target.hostname === '127.0.0.1') return true;
    return false;
  } catch {
    return false;
  }
}

function loadWindowState() {
  const saved = readJsonSafe(getWindowStatePath(), {});
  return {
    width: typeof saved.width === 'number' && saved.width >= 960 ? saved.width : 1440,
    height: typeof saved.height === 'number' && saved.height >= 640 ? saved.height : 900,
    x: typeof saved.x === 'number' ? saved.x : undefined,
    y: typeof saved.y === 'number' ? saved.y : undefined,
    isMaximized: Boolean(saved.isMaximized),
  };
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  const isMaximized = win.isMaximized();
  const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
  writeJsonSafe(getWindowStatePath(), {
    ...bounds,
    isMaximized,
  });
}

async function requestMacMediaPermissionsIfNeeded() {
  if (process.platform !== 'darwin') return;
  try {
    const camStatus = systemPreferences.getMediaAccessStatus('camera');
    if (camStatus === 'not-determined') {
      await systemPreferences.askForMediaAccess('camera');
    }
    const micStatus = systemPreferences.getMediaAccessStatus('microphone');
    if (micStatus === 'not-determined') {
      await systemPreferences.askForMediaAccess('microphone');
    }
  } catch {
    // Ignore if unavailable
  }
}

function setupSessionPermissions() {
  const appSession = session.fromPartition(PARTITION);

  appSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) return false;
    return isTrustedOrigin(requestingOrigin);
  });

  appSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details?.requestingUrl || webContents.getURL();
    if (ALLOWED_PERMISSIONS.has(permission) && isTrustedOrigin(origin)) {
      if (permission === 'media' || permission === 'videoCapture' || permission === 'audioCapture') {
        void requestMacMediaPermissionsIfNeeded();
      }
      callback(true);
      return;
    }
    callback(false);
  });
}

function openServerSettingsDialog() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 460,
    height: 250,
    resizable: false,
    minimizable: false,
    maximizable: false,
    modal: Boolean(mainWindow),
    parent: mainWindow || undefined,
    title: 'Cấu hình máy chủ ShopeeOps',
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, 'settings-url.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function navigateMainPath(routePath) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const base = getServerUrl();
  mainWindow.loadURL(`${base}${routePath}`);
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: 'Giới thiệu ShopeeOps' },
              { type: 'separator' },
              {
                label: 'Cấu hình địa chỉ máy chủ...',
                accelerator: 'CmdOrCtrl+,',
                click: () => openServerSettingsDialog(),
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide', label: 'Ẩn ShopeeOps' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: 'Thoát ShopeeOps' },
            ],
          },
        ]
      : []),
    {
      label: 'Tệp',
      submenu: [
        {
          label: 'In trang hiện tại',
          accelerator: 'CmdOrCtrl+P',
          click: () => mainWindow?.webContents.print({ silent: false, printBackground: true }),
        },
        { type: 'separator' },
        {
          label: 'Cấu hình địa chỉ máy chủ...',
          accelerator: isMac ? undefined : 'Ctrl+,',
          click: () => openServerSettingsDialog(),
        },
        {
          label: 'Mở trên trình duyệt mặc định',
          click: () => {
            const current = mainWindow?.webContents.getURL() || getServerUrl();
            if (current.startsWith('http://') || current.startsWith('https://')) {
              shell.openExternal(current);
            }
          },
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Đóng cửa sổ' } : { role: 'quit', label: 'Thoát' },
      ],
    },
    {
      label: 'Chỉnh sửa',
      submenu: [
        { role: 'undo', label: 'Hoàn tác' },
        { role: 'redo', label: 'Làm lại' },
        { type: 'separator' },
        { role: 'cut', label: 'Cắt' },
        { role: 'copy', label: 'Sao chép' },
        { role: 'paste', label: 'Dán' },
        { role: 'selectAll', label: 'Chọn tất cả' },
      ],
    },
    {
      label: 'Điều hướng',
      submenu: [
        { label: 'Tổng quan', accelerator: 'CmdOrCtrl+1', click: () => navigateMainPath('/') },
        {
          label: 'Quét & Đóng đơn',
          accelerator: 'CmdOrCtrl+2',
          click: () => navigateMainPath('/scan'),
        },
        {
          label: 'Đóng đơn (Video)',
          accelerator: 'CmdOrCtrl+3',
          click: () => navigateMainPath('/packing'),
        },
        {
          label: 'Ghép Bill',
          accelerator: 'CmdOrCtrl+4',
          click: () => navigateMainPath('/bill-merge'),
        },
        {
          label: 'Quản lý Kho',
          accelerator: 'CmdOrCtrl+5',
          click: () => navigateMainPath('/inventory'),
        },
        {
          label: 'Đơn hàng',
          accelerator: 'CmdOrCtrl+6',
          click: () => navigateMainPath('/orders'),
        },
        {
          label: 'Thống kê & Biểu đồ',
          accelerator: 'CmdOrCtrl+7',
          click: () => navigateMainPath('/analytics'),
        },
        {
          label: 'Cấu hình',
          accelerator: 'CmdOrCtrl+8',
          click: () => navigateMainPath('/settings'),
        },
      ],
    },
    {
      label: 'Hiển thị',
      submenu: [
        {
          label: 'Tải lại',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (!mainWindow) return;
            const currentUrl = mainWindow.webContents.getURL();
            if (currentUrl.startsWith('file://')) {
              mainWindow.loadURL(getServerUrl());
            } else {
              mainWindow.webContents.reload();
            }
          },
        },
        { role: 'forceReload', label: 'Tải lại sạch (Bỏ cache)' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Thu phóng mặc định' },
        { role: 'zoomIn', label: 'Phóng to' },
        { role: 'zoomOut', label: 'Thu nhỏ' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Toàn màn hình' },
        { type: 'separator' },
        {
          label: 'Xóa bộ nhớ đệm (Cache)',
          click: async () => {
            const appSession = session.fromPartition(PARTITION);
            await appSession.clearCache();
            mainWindow?.webContents.reloadIgnoringCache();
          },
        },
        { role: 'toggleDevTools', label: 'Công cụ lập trình (DevTools)' },
      ],
    },
    {
      label: 'Cửa sổ',
      submenu: [
        { role: 'minimize', label: 'Thu nhỏ' },
        { role: 'zoom', label: 'Phóng to cửa sổ' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : []),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  const state = loadWindowState();
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');

  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 1024,
    minHeight: 680,
    title: 'ShopeeOps',
    backgroundColor: '#f8fafc',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  if (state.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Handle popups / target="_blank" links cleanly
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isTrustedOrigin(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1200,
          height: 820,
          backgroundColor: '#f8fafc',
          webPreferences: {
            partition: PARTITION,
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Show clean offline fallback screen if the main frame fails to connect
  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      // Ignore user-aborted navigations (ERR_ABORTED = -3)
      if (errorCode === -3) return;
      const offlineFile = path.join(__dirname, 'offline.html');
      mainWindow?.loadFile(offlineFile, {
        query: {
          error: `${errorDescription} (${errorCode}) — ${validatedURL || getServerUrl()}`,
        },
      });
    },
  );

  mainWindow.on('close', () => {
    saveWindowState(mainWindow);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(getServerUrl());
}

// IPC handlers
ipcMain.handle('desktop:get-server-url', () => getServerUrl());
ipcMain.handle('desktop:set-server-url', (_event, url) => {
  const saved = saveServerUrl(url);
  mainWindow?.loadURL(saved);
  return saved;
});
ipcMain.handle('desktop:reset-server-url', () => {
  const saved = saveServerUrl(DEFAULT_SERVER_URL);
  mainWindow?.loadURL(saved);
  return saved;
});
ipcMain.handle('desktop:retry-load', () => {
  mainWindow?.loadURL(getServerUrl());
  return true;
});
ipcMain.handle('desktop:open-external', (_event, url) => {
  if (typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'))) {
    shell.openExternal(url);
  }
});
ipcMain.handle('desktop:print-page', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  win?.webContents.print({ silent: false, printBackground: true });
});

// Single instance lock (keeps desktop app clean like native macOS/Windows apps)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    app.setName('ShopeeOps');
    setupSessionPermissions();
    buildAppMenu();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      } else {
        mainWindow?.show();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

// Graceful fallback dialog for unexpected uncaught errors in main process
process.on('uncaughtException', (err) => {
  console.error('[ShopeeOps Desktop Error]', err);
  if (app.isReady()) {
    dialog.showErrorBox('ShopeeOps Desktop', err.message || String(err));
  }
});
