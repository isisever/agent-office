'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('away', {
  unlock: (pin) => ipcRenderer.invoke('away:unlock', pin || ''),
  info: () => ipcRenderer.invoke('away:info'),
});
