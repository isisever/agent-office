'use strict';
// v3.212 Remote desktop, controlled side (main process). startCapture() owns the hidden capture window that encodes the
// primary display and pushes frames onto the stream; createHost() ties it to the link (rd-open -> accept/deny), the
// always-on banner, the tray item and the audit log. Input and clipboard go to ./rd-session (real injection + clipboard); ./rd-input-stub stays the no-op default for tests and the loopback.
const path = require('path');
const fs = require('fs');
const R = require('./rd-core');
const inputStub = require('./rd-input-stub');

const RENDERER = path.join(__dirname, '..', 'renderer');
const webPrefs = () => ({ preload: path.join(RENDERER, 'rd-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false });

/** One-line audit log (no frame data, no keystrokes). */
function auditLogger(dir) {
  const file = path.join(dir, 'rd-audit.log');
  return (line) => { try { fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`); } catch { /* best effort */ } };
}

/**
 * Capture the primary display and stream it. stream = rd-stream session { send, onFrame, close }.
 * @returns {Promise<{ stop(): void, displays: any[] }>}
 */
async function startCapture({ stream, electron, input = inputStub, onEnd }) {
  const { BrowserWindow, desktopCapturer, ipcMain, screen } = electron;
  const disp = screen.getPrimaryDisplay();
  const sf = disp.scaleFactor || 1;
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
  if (!src) throw new Error('no-screen');
  const win = new BrowserWindow({ show: false, width: 320, height: 200, webPreferences: webPrefs() });
  const wid = win.webContents.id;
  const limiter = new R.InputLimiter();
  let stopped = false;
  const mine = (e) => e.sender.id === wid;
  const onCfg = (e, cfg) => { if (mine(e)) stream.send(R.FRAME.VIDEO_CONFIG, Buffer.from(JSON.stringify({ codec: cfg.codec, w: cfg.w, h: cfg.h }))); };
  const onChunk = (e, key, ts, data) => {
    if (!mine(e) || stopped) return;
    const head = Buffer.alloc(9); head[0] = key ? 1 : 0; head.writeDoubleBE(Number(ts) || 0, 1);
    try { stream.send(R.FRAME.VIDEO_CHUNK, Buffer.concat([head, Buffer.from(data)])); } catch { /* frame too large: dropped, next keyframe heals */ }
  };
  ipcMain.on('rd:cap-config', onCfg); ipcMain.on('rd:cap-chunk', onChunk);
  stream.onFrame((f) => {
    if (stopped) return;
    if (f.type === R.FRAME.INPUT) { if (!limiter.take()) return; const evt = R.unpackInput(Buffer.from(f.payload)); if (evt) { try { input.onInputEvent(evt); } catch (e) { console.error('rd input:', e.message); } } }
    else if (f.type === R.FRAME.KF_REQUEST) win.webContents.send('rd:cap-kf');
    else if (f.type === R.FRAME.CLIP) { const text = Buffer.from(f.payload).subarray(0, R.MAX_CLIP_BYTES).toString('utf8'); try { input.onClipboard(text); } catch (e) { console.error('rd clip:', e.message); } }
  });
  await win.loadFile(path.join(RENDERER, 'rd-capture.html'));
  win.webContents.send('rd:cap-start', { sourceId: src.id, maxFps: 30, bitrate: Math.min(12e6, Math.max(2e6, disp.size.width * disp.size.height * sf * sf * 2.5)) });
  const stop = () => {
    if (stopped) return; stopped = true;
    ipcMain.removeListener('rd:cap-config', onCfg); ipcMain.removeListener('rd:cap-chunk', onChunk);
    try { win.destroy(); } catch { /* gone */ }
    try { stream.close(); } catch { /* gone */ }
    try { input.stop?.(); } catch { /* gone */ }
    onEnd?.();
  };
  return { stop, displays: [{ id: 0, w: Math.round(disp.size.width * sf), h: Math.round(disp.size.height * sf), scale: sf }] };
}

/** The always-on "Being controlled by" strip: not closable, no focus steal. */
function openBanner({ BrowserWindow, screen }, name, onDisconnect, ipcMain, labels = {}) {
  const wa = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({ x: wa.x + Math.round(wa.width / 2) - 230, y: wa.y, width: 460, height: 36, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, closable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, transparent: false, webPreferences: webPrefs() });
  win.setAlwaysOnTop(true, 'screen-saver');
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* not on every OS */ }
  win.loadFile(path.join(RENDERER, 'rd-banner.html'), { query: { name, msg: labels.msg || `Being controlled by ${name}`, btn: labels.btn || 'Disconnect' } }).then(() => win.showInactive());
  const on = (e) => { if (e.sender.id === win.webContents.id) onDisconnect(); };
  ipcMain.on('rd:banner-disconnect', on);
  win.on('close', (e) => { if (!win.forceClose) e.preventDefault(); });   // cannot be hidden by the controller or the user
  return () => { ipcMain.removeListener('rd:banner-disconnect', on); win.forceClose = true; try { win.destroy(); } catch { /* gone */ } };
}

/**
 * Glue for the app: link 'rd-open' -> permission checks -> stream + capture + banner + tray; link 'rd-end' tears down.
 * deps: { link, dht() -> HyperDHT, electron, userData, t(key, vars), setTrayItem(label|null, onClick), openSetup(kind), perms() -> {screen, accessibility} }
 */
function createHost(deps) {
  const { link, electron, userData, t } = deps;
  const audit = auditLogger(userData);
  let live = null;   // { id, stop, closeBanner, closeServer }
  const finish = (reason) => {
    if (!live) return; const s = live; live = null;
    audit(`rd end id=${s.id} peer=${s.peer} role=host reason=${reason}`);
    try { s.stop(); } catch { /* ended */ } try { s.closeBanner(); } catch { /* ended */ } try { s.closeServer(); } catch { /* ended */ }
    deps.setTrayItem(null);
  };
  link.on('rd-open', async ({ device, id, want, accept, deny }) => {
    try {
      const p = deps.perms();
      if (p.screen !== 'granted') { deps.openSetup('screen'); return deny('no-screen-permission'); }
      if (want?.input !== false && p.accessibility !== true) { deps.openSetup('accessibility'); return deny('no-accessibility'); }
      let sess = null; let closeBanner = () => {};
      const hs = await require('./rd-stream').hostStream({ dht: deps.dht(), controllerPub: device.pub,
        onSession: async (stream) => {
          try {
            sess = await startCapture({ stream, electron, input: deps.input || require('./rd-session').createHostInput({ electron, stream, viewerOs: want?.os }), onEnd: () => { if (live?.id === id) link.rdEnd(id, 'error'); } });
            closeBanner = openBanner(electron, device.name, () => link.rdEnd(id, 'host-user'), electron.ipcMain, { msg: t('rd.beingControlled', { name: device.name }), btn: t('rd.disconnect') });
            deps.setTrayItem(t('rd.beingControlled', { name: device.name }), () => link.rdEnd(id, 'host-user'));
          } catch (e) { console.error('rd capture:', e.message); link.rdEnd(id, 'error'); }
        },
        onClose: () => { if (live?.id === id) link.rdEnd(id, 'offline'); } });
      const disp = electron.screen.getPrimaryDisplay(); const sf = disp.scaleFactor || 1;
      live = { id, peer: device.name, stop: () => sess?.stop(), closeBanner: () => closeBanner(), closeServer: hs.close };
      if (!accept({ server: hs.server, token: hs.token, os: process.platform, displays: [{ id: 0, w: Math.round(disp.size.width * sf), h: Math.round(disp.size.height * sf), scale: sf }] })) { finish('revoked'); return; }
      audit(`rd start id=${id} peer=${device.name} pub=${device.pub.slice(0, 12)} role=host`);
    } catch (e) { console.error('rd-open:', e.message); deny('off'); }
  });
  link.on('rd-end', ({ id, role, reason }) => { if (role === 'host' && live?.id === id) finish(reason); });
  return { end: (reason = 'host-user') => { if (live) link.rdEnd(live.id, reason); }, active: () => Boolean(live) };
}

module.exports = { startCapture, openBanner, createHost, auditLogger };
