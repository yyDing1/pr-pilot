const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  setTheme: (mode) => ipcRenderer.invoke('set-theme', mode),
  getGhStatus: () => ipcRenderer.invoke('get-gh-status'),
  ensureGhLogin: (forceWeb = false) => ipcRenderer.invoke('ensure-gh-login', forceWeb),
});
