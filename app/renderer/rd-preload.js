'use strict';
// Preload of the remote desktop windows (capture, viewer, banner): a narrow, whitelisted IPC bridge.
const { contextBridge, ipcRenderer } = require('electron');
const SEND = new Set(['rd:cap-config', 'rd:cap-chunk', 'rd:cap-error', 'rd:cap-log', 'rd:view-page-ready', 'rd:view-log', 'rd:view-input', 'rd:view-kf', 'rd:view-clip', 'rd:view-clip-enabled', 'rd:view-disconnect', 'rd:view-fatal', 'rd:banner-disconnect']);
const RECV = new Set(['rd:cap-start', 'rd:cap-kf', 'rd:view-config', 'rd:view-chunk', 'rd:view-ready', 'rd:view-error']);
contextBridge.exposeInMainWorld('rd', {
  send: (ch, ...a) => { if (SEND.has(ch)) ipcRenderer.send(ch, ...a); },
  on: (ch, fn) => { if (RECV.has(ch)) ipcRenderer.on(ch, (_e, ...a) => fn(...a)); },
});
