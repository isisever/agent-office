'use strict';
// Preload of the native VPN code window: it can only submit or cancel one request (the code goes to main only).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('vpnCode', {
  submit: (id, code) => ipcRenderer.invoke('vpn:codeSubmit', id, code),
  cancel: (id) => ipcRenderer.invoke('vpn:codeCancel', id),
});
