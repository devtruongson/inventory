const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shopeeOpsDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
  getServerUrl: () => ipcRenderer.invoke('desktop:get-server-url'),
  setServerUrl: (url) => ipcRenderer.invoke('desktop:set-server-url', url),
  resetServerUrl: () => ipcRenderer.invoke('desktop:reset-server-url'),
  retryLoad: () => ipcRenderer.invoke('desktop:retry-load'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  printPage: () => ipcRenderer.invoke('desktop:print-page'),
});
