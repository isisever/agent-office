'use strict';
// Meetings: wires the capture host to Electron (WP3 calls register(deps) from main.js). The meet-cap:* channels are
// accepted only from the capture window's webContents.
const store = require('./store.js');
const { createCaptureHost } = require('./capture-host.js');

/** @type {ReturnType<typeof createCaptureHost> | null} */
let host = null;

/**
 * @param {{ app?: any, ipcMain: any, BrowserWindow: any, session: any, desktopCapturer: any, systemPreferences?: any,
 *           userDataDir: string, send?: (channel: string, payload: any) => void }} deps
 * @returns {ReturnType<typeof createCaptureHost>}
 */
function register(deps) {
  if (host) return host;
  store.configure(deps.userDataDir);
  const h = createCaptureHost({ ...deps, store });
  const guard = (/** @type {(...a: any[]) => void} */ fn) => (/** @type {any} */ e, /** @type {any[]} */ ...args) => {
    const wc = h.captureWebContents();
    if (!wc || !e || e.sender !== wc) return;
    fn(...args);
  };
  deps.ipcMain.on('meet-cap:pcm', guard((/** @type {string} */ ch, /** @type {any} */ buf) => h.onPcm(ch, buf)));
  deps.ipcMain.on('meet-cap:level', guard((/** @type {any} */ lv) => h.onLevel(lv)));
  deps.ipcMain.on('meet-cap:startOffset', guard((/** @type {any} */ m) => h.onStartOffset(m)));
  deps.ipcMain.on('meet-cap:status', guard((/** @type {any} */ st) => h.onStatus(st)));
  host = h;
  return h;
}

/** The registered host (null before register()). WP3 uses it for meetings:start/stop/... and meetingsBusy(). */
const getHost = () => host;
/** Test hook. */
const _reset = () => { host = null; };

module.exports = { register, getHost, _reset };
