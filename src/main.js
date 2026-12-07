const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  net,
  powerSaveBlocker,
  session,
  shell,
  systemPreferences,
} = require('electron');

const DEFAULT_SERVER_URL = (process.env.SHOPEEOPS_URL || 'https://kho.fstack.asia').replace(
  /\/+$/,
  '',
);
const GITHUB_RELEASES_API = 'https://api.github.com/repos/devtruongson/inventory/releases/latest';
const GITHUB_RELEASES_PAGE = 'https://github.com/devtruongson/inventory/releases';
const PARTITION = 'persist:shopeeops';
const MATTERMOST_CHAT_URL = 'https://chat.fstack.io.vn/';
const TRUSTED_EMBED_HOSTS = new Set(['ecommerce.fstack.asia', 'kho.fstack.asia', 'chat.fstack.io.vn']);
const WATCH_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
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

const DEFAULT_CONFIG = {
  serverUrl: DEFAULT_SERVER_URL,
  defaultPrinter: '',
  silentPrint: false,
  printPageSize: 'Default', // Default | A4 | A6 | Thermal100x150
  keepAwake: true,
  minimizeToTray: true,
  enableNotifications: true,
  watchFolderEnabled: false,
  watchFolderPath: '',
  watchFolderMoveProcessed: true,
};

let mainWindow = null;
let chatWindow = null;
let settingsWindow = null;
let tray = null;
let isQuitting = false;
let hasShownTrayHint = false;
let powerSaveId = null;

// Watch folder runtime state
let folderWatcher = null;
const processedFiles = new Set();
const pendingTimers = new Map();

function getIconPath() {
  return path.join(__dirname, '..', 'build', 'icon.png');
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function getChatWindowStatePath() {
  return path.join(app.getPath('userData'), 'chat-window-state.json');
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
    // Ignore filesystem write errors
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

function getConfig() {
  const saved = readJsonSafe(getConfigPath(), {});
  const merged = { ...DEFAULT_CONFIG, ...saved };
  merged.serverUrl = process.env.SHOPEEOPS_URL
    ? normalizeServerUrl(process.env.SHOPEEOPS_URL)
    : normalizeServerUrl(merged.serverUrl);
  return merged;
}

function updateConfig(partial) {
  const prev = getConfig();
  const next = { ...prev, ...partial };
  next.serverUrl = normalizeServerUrl(next.serverUrl);
  writeJsonSafe(getConfigPath(), next);

  applyPowerSaveState(next.keepAwake);
  setupWatchFolder(next);
  refreshTrayMenu();
  buildAppMenu();

  if (partial.serverUrl && next.serverUrl !== prev.serverUrl && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.loadURL(next.serverUrl);
  }
  return next;
}

function getServerUrl() {
  return getConfig().serverUrl;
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

// ---------- Feature 2A: Keep Screen Awake (powerSaveBlocker) ----------
function applyPowerSaveState(enabled) {
  if (enabled) {
    if (powerSaveId === null || !powerSaveBlocker.isStarted(powerSaveId)) {
      powerSaveId = powerSaveBlocker.start('prevent-display-sleep');
    }
  } else if (powerSaveId !== null) {
    if (powerSaveBlocker.isStarted(powerSaveId)) {
      powerSaveBlocker.stop(powerSaveId);
    }
    powerSaveId = null;
  }
}

// ---------- Feature 4: Native Desktop Notifications ----------
function showNativeNotification({ title, body, route, force = false }) {
  const cfg = getConfig();
  if (!force && !cfg.enableNotifications) return;
  if (!Notification.isSupported()) return;

  const iconPath = getIconPath();
  const notif = new Notification({
    title: title || 'ShopeeOps',
    body: body || '',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    silent: false,
  });

  notif.on('click', () => {
    showAndFocusMainWindow();
    if (route && typeof route === 'string' && route.startsWith('/')) {
      navigateMainPath(route);
    }
  });

  notif.show();
}

// ---------- Feature 1: Silent Print & Printer Config ----------
function resolvePrintPageSize(sizeKey) {
  // Electron webContents.print pageSize expects microns (1 mm = 1000 microns)
  if (sizeKey === 'A4') return { width: 210000, height: 297000 };
  if (sizeKey === 'A6') return { width: 105000, height: 148000 };
  if (sizeKey === 'Thermal100x150') return { width: 100000, height: 150000 };
  return undefined;
}

function executePrint(webContents, overrides = {}) {
  if (!webContents || webContents.isDestroyed()) return Promise.resolve({ ok: false });
  const cfg = getConfig();
  const silent =
    typeof overrides.silent === 'boolean' ? overrides.silent : Boolean(cfg.silentPrint);
  const deviceName =
    typeof overrides.deviceName === 'string' ? overrides.deviceName : cfg.defaultPrinter || '';
  const pageSize = resolvePrintPageSize(overrides.pageSize || cfg.printPageSize);

  const printOpts = {
    silent,
    printBackground: true,
    ...(deviceName ? { deviceName } : {}),
    ...(pageSize ? { pageSize, margins: { marginType: 'none' } } : {}),
  };

  return new Promise((resolve) => {
    webContents.print(printOpts, (success, failureReason) => {
      if (!success && failureReason && failureReason !== 'cancelled') {
        showNativeNotification({
          title: 'Lỗi in ấn',
          body: `Không thể in: ${failureReason}`,
          force: true,
        });
      }
      resolve({ ok: success, error: failureReason || undefined });
    });
  });
}

// ---------- Feature 5: Auto-Check Updates from GitHub Releases ----------
function compareSemver(a, b) {
  const pa = String(a || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function pickInstallerAssetUrl(assets = []) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  if (process.platform === 'darwin') {
    const archTag = process.arch === 'arm64' ? 'arm64' : 'x64';
    const dmg = assets.find((a) => a.name?.endsWith(`${archTag}.dmg`));
    if (dmg?.browser_download_url) return dmg.browser_download_url;
    const anyDmg = assets.find((a) => a.name?.endsWith('.dmg'));
    if (anyDmg?.browser_download_url) return anyDmg.browser_download_url;
  } else if (process.platform === 'win32') {
    const setup = assets.find((a) => /Setup.*\.exe$/i.test(a.name || ''));
    if (setup?.browser_download_url) return setup.browser_download_url;
    const anyExe = assets.find((a) => /\.exe$/i.test(a.name || ''));
    if (anyExe?.browser_download_url) return anyExe.browser_download_url;
  }
  return null;
}

async function checkForUpdates({ manual = false } = {}) {
  try {
    const res = await net.fetch(GITHUB_RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `ShopeeOps-Desktop/${app.getVersion()}`,
      },
    });
    if (!res.ok) {
      if (manual) {
        dialog.showMessageBox(mainWindow || undefined, {
          type: 'info',
          title: 'Kiểm tra cập nhật',
          message: 'Không thể kiểm tra bản cập nhật lúc này.',
          detail: `HTTP ${res.status} — Bạn có thể xem trực tiếp trên trang GitHub Releases.`,
          buttons: ['Mở GitHub Releases', 'Đóng'],
        }).then(({ response }) => {
          if (response === 0) shell.openExternal(GITHUB_RELEASES_PAGE);
        });
      }
      return { hasUpdate: false };
    }

    const release = await res.json();
    const latestTag = String(release.tag_name || '').trim();
    const currentVersion = app.getVersion();

    if (latestTag && compareSemver(latestTag, currentVersion) > 0) {
      const downloadUrl =
        pickInstallerAssetUrl(release.assets) || release.html_url || GITHUB_RELEASES_PAGE;
      const { response } = await dialog.showMessageBox(mainWindow || undefined, {
        type: 'info',
        title: 'Có bản cập nhật mới — ShopeeOps Desktop',
        message: `Phiên bản mới ${latestTag} đã sẵn sàng!`,
        detail: `Phiên bản hiện tại: v${currentVersion}\nBấm "Tải bản mới" để tải bộ cài trực tiếp cho ${
          process.platform === 'darwin' ? `macOS (${process.arch})` : 'Windows'
        }.`,
        buttons: ['Tải bản mới', 'Xem trang Release', 'Để sau'],
        defaultId: 0,
        cancelId: 2,
      });

      if (response === 0) {
        shell.openExternal(downloadUrl);
      } else if (response === 1) {
        shell.openExternal(release.html_url || GITHUB_RELEASES_PAGE);
      }
      return { hasUpdate: true, latestTag, downloadUrl };
    }

    if (manual) {
      await dialog.showMessageBox(mainWindow || undefined, {
        type: 'info',
        title: 'Kiểm tra cập nhật',
        message: `Bạn đang dùng phiên bản mới nhất (v${currentVersion})!`,
        buttons: ['OK'],
      });
    }
    return { hasUpdate: false, latestTag };
  } catch (err) {
    if (manual) {
      await dialog.showMessageBox(mainWindow || undefined, {
        type: 'warning',
        title: 'Kiểm tra cập nhật',
        message: 'Không thể kết nối GitHub để kiểm tra cập nhật.',
        detail: err instanceof Error ? err.message : String(err),
        buttons: ['OK'],
      });
    }
    return { hasUpdate: false };
  }
}

// ---------- Feature 6: Watch Folder -> Auto OCR into Active Scan Room ----------
function stopWatchFolder() {
  if (folderWatcher) {
    try {
      folderWatcher.close();
    } catch {
      // Ignore
    }
    folderWatcher = null;
  }
  for (const timer of pendingTimers.values()) {
    clearTimeout(timer);
  }
  pendingTimers.clear();
}

function getMimeFromExt(ext) {
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

async function processWatchedImageFile(fullPath, filename) {
  const ext = path.extname(filename).toLowerCase();
  if (!WATCH_IMAGE_EXTS.has(ext)) return;

  try {
    if (!fs.existsSync(fullPath)) return;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size < 1024 || stat.size > 15 * 1024 * 1024) return;

    const dedupeKey = `${fullPath}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
    if (processedFiles.has(dedupeKey)) return;
    processedFiles.add(dedupeKey);

    if (!mainWindow || mainWindow.isDestroyed()) return;

    // Grab current logged-in auth token & active scan room ID directly from web app localStorage
    const ctx = await mainWindow.webContents.executeJavaScript(
      `(() => {
        try {
          return {
            token: localStorage.getItem('shopeeops_auth_token') || '',
            sessionId: localStorage.getItem('shopeeops_scan_session') || '',
          };
        } catch {
          return { token: '', sessionId: '' };
        }
      })()`,
    );

    if (!ctx?.token) {
      showNativeNotification({
        title: 'Watch Folder cần đăng nhập',
        body: `Phát hiện ảnh ${filename} nhưng bạn chưa đăng nhập ShopeeOps.`,
        force: true,
      });
      return;
    }

    const buf = fs.readFileSync(fullPath);
    const dataUrl = `data:${getMimeFromExt(ext)};base64,${buf.toString('base64')}`;
    const serverUrl = getServerUrl();

    const res = await net.fetch(`${serverUrl}/api/orders/ocr-image`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.token}`,
      },
      body: JSON.stringify({
        imageBase64: dataUrl,
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${errText.slice(0, 120)}`);
    }

    const json = await res.json();
    const scan = json?.scan;

    // Optionally move processed image to `da-xu-ly/` subfolder
    const cfg = getConfig();
    if (cfg.watchFolderMoveProcessed && fs.existsSync(fullPath)) {
      const doneDir = path.join(path.dirname(fullPath), 'da-xu-ly');
      fs.mkdirSync(doneDir, { recursive: true });
      const targetName = fs.existsSync(path.join(doneDir, filename))
        ? `${Date.now()}-${filename}`
        : filename;
      try {
        fs.renameSync(fullPath, path.join(doneDir, targetName));
      } catch {
        // Ignore if file is locked by another app
      }
    }

    if (scan) {
      const code = scan.orderCode || scan.trackingCode || filename;
      showNativeNotification({
        title: scan.isDuplicate
          ? `⚠️ Watch Folder — Trùng đơn ${code}`
          : `📸 Đã đọc phiếu từ thư mục`,
        body: `${filename} → ${code}${scan.recipientName ? ` · ${scan.recipientName}` : ''}`,
        route: '/scan',
      });
    }
  } catch (err) {
    showNativeNotification({
      title: 'Lỗi đọc ảnh Watch Folder',
      body: `${filename}: ${err instanceof Error ? err.message : String(err)}`,
      force: true,
    });
  }
}

function setupWatchFolder(cfg) {
  stopWatchFolder();
  processedFiles.clear();

  if (!cfg.watchFolderEnabled || !cfg.watchFolderPath) return;
  if (!fs.existsSync(cfg.watchFolderPath)) return;

  // Seed existing files so we don't re-upload old images on app startup
  try {
    for (const entry of fs.readdirSync(cfg.watchFolderPath)) {
      const fullPath = path.join(cfg.watchFolderPath, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          processedFiles.add(`${fullPath}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
        }
      } catch {
        // Ignore
      }
    }
  } catch {
    // Ignore
  }

  try {
    folderWatcher = fs.watch(cfg.watchFolderPath, (_eventType, filename) => {
      if (!filename) return;
      const nameStr = String(filename);
      const ext = path.extname(nameStr).toLowerCase();
      if (!WATCH_IMAGE_EXTS.has(ext)) return;

      const fullPath = path.join(cfg.watchFolderPath, nameStr);
      const prevTimer = pendingTimers.get(fullPath);
      if (prevTimer) clearTimeout(prevTimer);

      // Debounce 450ms to make sure the file finished writing to disk
      const timer = setTimeout(() => {
        pendingTimers.delete(fullPath);
        void processWatchedImageFile(fullPath, nameStr);
      }, 450);
      pendingTimers.set(fullPath, timer);
    });
  } catch (err) {
    console.error('[WatchFolder Error]', err);
  }
}

// ---------- Window State & Helpers ----------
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
  writeJsonSafe(getWindowStatePath(), { ...bounds, isMaximized });
}

function showAndFocusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function navigateMainPath(routePath) {
  showAndFocusMainWindow();
  const base = getServerUrl();
  mainWindow?.loadURL(`${base}${routePath}`);
}

async function requestMacMediaPermissionsIfNeeded() {
  if (process.platform !== 'darwin') return;
  try {
    if (systemPreferences.getMediaAccessStatus('camera') === 'not-determined') {
      await systemPreferences.askForMediaAccess('camera');
    }
    if (systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') {
      await systemPreferences.askForMediaAccess('microphone');
    }
  } catch {
    // Ignore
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

// ---------- Feature 2B: System Tray ----------
function refreshTrayMenu() {
  if (!tray) return;
  const cfg = getConfig();
  const watchLabel =
    cfg.watchFolderEnabled && cfg.watchFolderPath
      ? `Watch Folder: ${path.basename(cfg.watchFolderPath)}`
      : 'Theo dõi thư mục ảnh (Watch Folder)';

  const menu = Menu.buildFromTemplate([
    { label: 'Mở ShopeeOps', click: () => showAndFocusMainWindow() },
    { type: 'separator' },
    { label: 'Quét & Đóng đơn', click: () => navigateMainPath('/scan') },
    { label: 'Ghép Bill', click: () => navigateMainPath('/bill-merge') },
    { label: 'Nhập hàng TQ', click: () => navigateMainPath('/import-tracking') },
    { label: 'Đơn hàng', click: () => navigateMainPath('/orders') },
    { label: 'Chat nội bộ (Mattermost)', click: () => openChatWindow() },
    { type: 'separator' },
    {
      label: 'In nhanh không hộp thoại (Silent Print)',
      type: 'checkbox',
      checked: Boolean(cfg.silentPrint),
      click: (item) => updateConfig({ silentPrint: item.checked }),
    },
    {
      label: 'Giữ màn hình luôn sáng',
      type: 'checkbox',
      checked: Boolean(cfg.keepAwake),
      click: (item) => updateConfig({ keepAwake: item.checked }),
    },
    {
      label: 'Chạy nền Tray khi bấm đóng X',
      type: 'checkbox',
      checked: Boolean(cfg.minimizeToTray),
      click: (item) => updateConfig({ minimizeToTray: item.checked }),
    },
    {
      label: watchLabel,
      type: 'checkbox',
      checked: Boolean(cfg.watchFolderEnabled && cfg.watchFolderPath),
      click: async (item) => {
        if (item.checked && !cfg.watchFolderPath) {
          openSettingsDialog();
          return;
        }
        updateConfig({ watchFolderEnabled: item.checked });
      },
    },
    { type: 'separator' },
    { label: 'Cài đặt Desktop...', click: () => openSettingsDialog() },
    { label: 'Kiểm tra cập nhật...', click: () => void checkForUpdates({ manual: true }) },
    { type: 'separator' },
    {
      label: 'Thoát hẳn ShopeeOps',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  const iconPath = getIconPath();
  if (!fs.existsSync(iconPath)) return;

  const size = process.platform === 'darwin' ? 18 : 24;
  const trayIcon = nativeImage.createFromPath(iconPath).resize({ width: size, height: size });
  tray = new Tray(trayIcon);
  tray.setToolTip('ShopeeOps Desktop — Quản lý Kho & Đóng đơn');

  tray.on('click', () => {
    if (process.platform !== 'darwin') {
      showAndFocusMainWindow();
    }
  });
  tray.on('double-click', () => showAndFocusMainWindow());

  refreshTrayMenu();
}

// ---------- Settings Window ----------
function openSettingsDialog() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 560,
    height: 670,
    resizable: false,
    minimizable: false,
    maximizable: false,
    modal: Boolean(mainWindow && mainWindow.isVisible()),
    parent: mainWindow && mainWindow.isVisible() ? mainWindow : undefined,
    title: 'Cài đặt ShopeeOps Desktop',
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

// ---------- App Menu ----------
function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const cfg = getConfig();

  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: 'Giới thiệu ShopeeOps' },
              {
                label: 'Kiểm tra cập nhật...',
                click: () => void checkForUpdates({ manual: true }),
              },
              { type: 'separator' },
              {
                label: 'Cài đặt ShopeeOps Desktop...',
                accelerator: 'CmdOrCtrl+,',
                click: () => openSettingsDialog(),
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide', label: 'Ẩn ShopeeOps' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              {
                label: 'Thoát ShopeeOps',
                accelerator: 'Cmd+Q',
                click: () => {
                  isQuitting = true;
                  app.quit();
                },
              },
            ],
          },
        ]
      : []),
    {
      label: 'Tệp',
      submenu: [
        {
          label: cfg.silentPrint ? 'In nhanh (Silent Print)' : 'In trang hiện tại',
          accelerator: 'CmdOrCtrl+P',
          click: () => void executePrint(mainWindow?.webContents),
        },
        {
          label: 'In có hiện hộp thoại...',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => void executePrint(mainWindow?.webContents, { silent: false }),
        },
        { type: 'separator' },
        {
          label: 'Cài đặt máy in / Watch Folder / Máy chủ...',
          accelerator: isMac ? undefined : 'Ctrl+,',
          click: () => openSettingsDialog(),
        },
        {
          label: 'Kiểm tra cập nhật...',
          click: () => void checkForUpdates({ manual: true }),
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
        {
          label: 'Thoát hẳn ShopeeOps',
          accelerator: isMac ? 'Cmd+Q' : 'Alt+F4',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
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
        { type: 'separator' },
        {
          label: 'Chat nội bộ (Mattermost)',
          accelerator: 'CmdOrCtrl+9',
          click: () => openChatWindow(),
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

function openChatWindow() {
  if (chatWindow && !chatWindow.isDestroyed()) {
    if (chatWindow.isMinimized()) chatWindow.restore();
    chatWindow.show();
    chatWindow.focus();
    return;
  }

  const saved = readJsonSafe(getChatWindowStatePath(), {});
  const iconPath = getIconPath();

  chatWindow = new BrowserWindow({
    width: typeof saved.width === 'number' && saved.width >= 760 ? saved.width : 1180,
    height: typeof saved.height === 'number' && saved.height >= 560 ? saved.height : 820,
    x: typeof saved.x === 'number' ? saved.x : undefined,
    y: typeof saved.y === 'number' ? saved.y : undefined,
    minWidth: 760,
    minHeight: 560,
    title: 'ShopeeOps Chat — Mattermost',
    backgroundColor: '#ffffff',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (saved.isMaximized) {
    chatWindow.maximize();
  }

  chatWindow.once('ready-to-show', () => {
    chatWindow?.show();
  });

  chatWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  chatWindow.on('close', () => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    const isMaximized = chatWindow.isMaximized();
    const bounds = isMaximized ? chatWindow.getNormalBounds() : chatWindow.getBounds();
    writeJsonSafe(getChatWindowStatePath(), { ...bounds, isMaximized });
  });

  chatWindow.on('closed', () => {
    chatWindow = null;
  });

  chatWindow.loadURL(MATTERMOST_CHAT_URL);
}

// ---------- Main Window ----------
function createMainWindow() {
  const state = loadWindowState();
  const iconPath = getIconPath();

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

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      const offlineFile = path.join(__dirname, 'offline.html');
      mainWindow?.loadFile(offlineFile, {
        query: {
          error: `${errorDescription} (${errorCode}) — ${validatedURL || getServerUrl()}`,
        },
      });
    },
  );

  mainWindow.on('close', (event) => {
    saveWindowState(mainWindow);
    const cfg = getConfig();
    if (!isQuitting && cfg.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow?.hide();
      if (!hasShownTrayHint) {
        hasShownTrayHint = true;
        showNativeNotification({
          title: 'ShopeeOps đang chạy nền',
          body: 'Phòng quét & Watch Folder vẫn đang hoạt động. Bấm icon dưới khay hệ thống để mở lại.',
        });
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(getServerUrl());
}

// ---------- IPC Handlers ----------
ipcMain.handle('desktop:get-app-version', () => app.getVersion());
ipcMain.handle('desktop:get-config', () => getConfig());
ipcMain.handle('desktop:update-config', (_event, partial) => updateConfig(partial || {}));

ipcMain.handle('desktop:get-server-url', () => getServerUrl());
ipcMain.handle('desktop:set-server-url', (_event, url) => {
  const cfg = updateConfig({ serverUrl: url });
  mainWindow?.loadURL(cfg.serverUrl);
  return cfg.serverUrl;
});
ipcMain.handle('desktop:reset-server-url', () => {
  const cfg = updateConfig({ serverUrl: DEFAULT_SERVER_URL });
  mainWindow?.loadURL(cfg.serverUrl);
  return cfg.serverUrl;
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

ipcMain.handle('desktop:get-printers', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return [];
  try {
    return await mainWindow.webContents.getPrintersAsync();
  } catch {
    return [];
  }
});

ipcMain.handle('desktop:print-page', (event, options) => {
  const target = mainWindow?.webContents || event.sender;
  return executePrint(target, options || {});
});

ipcMain.handle('desktop:pick-watch-folder', async () => {
  const res = await dialog.showOpenDialog(settingsWindow || mainWindow || undefined, {
    title: 'Chọn thư mục theo dõi ảnh phiếu vận đơn',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths?.[0]) return null;
  return res.filePaths[0];
});

ipcMain.handle('desktop:open-watch-folder', () => {
  const folder = getConfig().watchFolderPath;
  if (folder && fs.existsSync(folder)) {
    shell.openPath(folder);
  }
});

ipcMain.handle('desktop:notify', (_event, payload) => {
  showNativeNotification(payload || {});
  return true;
});

ipcMain.handle('desktop:open-chat-window', () => {
  openChatWindow();
  return true;
});

ipcMain.handle('desktop:check-updates', (_event, opts) => checkForUpdates(opts || { manual: true }));

// ---------- App Lifecycle ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showAndFocusMainWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopWatchFolder();
    applyPowerSaveState(false);
  });

  app.whenReady().then(() => {
    app.setName('ShopeeOps');
    const cfg = getConfig();

    setupSessionPermissions();
    applyPowerSaveState(cfg.keepAwake);
    buildAppMenu();
    createTray();
    createMainWindow();
    setupWatchFolder(cfg);

    // Non-blocking background check for newer GitHub Release 8s after launch
    setTimeout(() => {
      void checkForUpdates({ manual: false });
    }, 8000);

    app.on('activate', () => {
      showAndFocusMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && (!getConfig().minimizeToTray || isQuitting)) {
      app.quit();
    }
  });
}

process.on('uncaughtException', (err) => {
  console.error('[ShopeeOps Desktop Error]', err);
  if (app.isReady()) {
    dialog.showErrorBox('ShopeeOps Desktop', err.message || String(err));
  }
});
