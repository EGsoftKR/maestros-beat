// Exposes the few desktop-only actions the game menu needs (quit, full screen) to the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('maestroDesktop', {
  quit: () => ipcRenderer.send('app:quit'),
  toggleFullScreen: () => ipcRenderer.send('app:fullscreen'),
});
