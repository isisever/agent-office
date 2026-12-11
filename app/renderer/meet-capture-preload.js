/* global require */
'use strict';
// Preload of the hidden capture window: a narrow bridge to main. Main only accepts these channels from this window.
// @ts-ignore sandboxed preload: `require` is injected; the renderer type check has no Node types
const { contextBridge, ipcRenderer } = /** @type {any} */ (require)('electron');

contextBridge.exposeInMainWorld('meetCap', {
  pcm: (/** @type {string} */ ch, /** @type {ArrayBuffer} */ buf) => ipcRenderer.send('meet-cap:pcm', ch, buf),
  level: (/** @type {{ mic: number, system: number }} */ lv) => ipcRenderer.send('meet-cap:level', lv),
  startOffset: (/** @type {{ ch: string, startOffsetMs: number }} */ m) => ipcRenderer.send('meet-cap:startOffset', m),
  status: (/** @type {{ system: string }} */ s) => ipcRenderer.send('meet-cap:status', s),
});
