const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shopeeOpsDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
  // App & Settings
  getAppVersion: () => ipcRenderer.invoke('desktop:get-app-version'),
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  updateConfig: (partial) => ipcRenderer.invoke('desktop:update-config', partial),

  // Server URL helpers (used by offline.html & settings)
  getServerUrl: () => ipcRenderer.invoke('desktop:get-server-url'),
  setServerUrl: (url) => ipcRenderer.invoke('desktop:set-server-url', url),
  resetServerUrl: () => ipcRenderer.invoke('desktop:reset-server-url'),
  retryLoad: () => ipcRenderer.invoke('desktop:retry-load'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),

  // Printing (Silent Print & Printer list)
  getPrinters: () => ipcRenderer.invoke('desktop:get-printers'),
  printPage: (options) => ipcRenderer.invoke('desktop:print-page', options),

  // Watch Folder
  pickWatchFolder: () => ipcRenderer.invoke('desktop:pick-watch-folder'),
  openWatchFolder: () => ipcRenderer.invoke('desktop:open-watch-folder'),

  // Native Notifications & Chat Window
  notify: (payload) => ipcRenderer.invoke('desktop:notify', payload),
  openChatWindow: () => ipcRenderer.invoke('desktop:open-chat-window'),

  // Updates (GitHub Releases)
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates', { manual: true }),
});
