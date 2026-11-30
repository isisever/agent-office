'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('away', {
  unlock: (pin) => ipcRenderer.invoke('away:unlock', pin || ''),
  onFocusPin: (cb) => ipcRenderer.on('away:focus-pin', () => cb()),
  info: () => ipcRenderer.invoke('away:info'),
});
