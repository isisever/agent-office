'use strict';
// v3.212 Remote desktop, controlling side (main process): connects the media stream, shows the viewer window and relays
// the window's input. openViewer() works on any rd-stream session, so the loopback self-test reuses it without a link.
const path = require('path');
const R = require('./rd-core');
const { auditLogger } = require('./rd-host');
const { debugLogger, createConfigReplay, createVideoWatchdog } = require('./rd-diag');

const RENDERER = path.join(__dirname, '..', 'renderer');

/** @returns {Promise<{ close(): void, win: any, showError(stage: string, detail?: string): void, hadVideo(): boolean }>} */
async function openViewer({ stream, electron, title, onClosed, hostOs, sync = true, clip = true, strings = {}, log = /** @type {(...a: any[]) => void} */ (() => {}), noVideoMs, onNoVideo, onFatal, onEarlyClose }) {
  const { BrowserWindow, ipcMain } = electron;
  const win = new BrowserWindow({ width: 1280, height: 760, title, backgroundColor: '#000', acceptFirstMouse: true, webPreferences: { backgroundThrottling: false, preload: path.join(RENDERER, 'rd-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
  const wid = win.webContents.id;
  let closed = false; let errorShown = false; let haveVideo = false; let hostReason = null;
  const toPage = (ch, ...a) => { try { if (!win.isDestroyed()) win.webContents.send(ch, ...a); } catch { /* window gone */ } };
  const replay = createConfigReplay((cfg) => toPage('rd:view-config', cfg));
  let watchdog = null;
  const showError = (code, detail) => { errorShown = true; watchdog?.done(); log('viewer', 'error-shown', { code, detail }); toPage('rd:view-error', { code, detail }); };
  const mine = (e) => e.sender.id === wid;
  let clipOn = clip !== false;
  const clipAvail = clip !== false;   // the viewer wished for it AND the host granted it; otherwise the watcher never exists
  let clipSync = null;
  const ensureSync = () => { if (!clipSync && sync && electron.clipboard) clipSync = require('./rd-session').createViewerSync({ clipboard: electron.clipboard, stream }); return clipSync; };
  if (clipOn) ensureSync();
  const map = hostOs ? (e) => require('./rd-session').mapShortcutEvent(e, process.platform, hostOs) : (e) => e;
  const onInput = (e, evt) => { if (mine(e)) { try { stream.send(R.FRAME.INPUT, R.packInput(map(evt))); } catch { /* malformed: dropped */ } } };
  const onKf = (e) => { if (mine(e)) { log('viewer', 'kf-request', {}); stream.send(R.FRAME.KF_REQUEST, Buffer.alloc(0)); } };
  const onPageReady = (e) => { if (mine(e)) { log('viewer', 'page-ready', { haveConfig: Boolean(replay.last()) }); replay.pageReady(); } };
  const onFatalMsg = (e) => { if (mine(e)) { log('viewer', 'page-fatal', {}); try { onFatal?.(); } catch { /* ignore */ } } };
  const onPageLog = (e, event, fields) => { if (mine(e)) log('viewer', String(event), fields && typeof fields === 'object' ? fields : {}); };
  const onClip = (e, text) => {
    if (!mine(e) || !clipOn) return;
    const b = Buffer.from(String(text || ''));
    if (b.length > R.MAX_CLIP_TEXT_BYTES) { console.warn(`rd clip: ${b.length} bytes skipped (max ${R.MAX_CLIP_TEXT_BYTES})`); return; }
    try { stream.send(R.FRAME.CLIP, b); } catch { /* stream gone: never throw out of an IPC handler */ }
  };
  const onClipEnabled = (e, on) => { if (!mine(e)) return; clipOn = on === true && clipAvail; if (clipOn) { const s = ensureSync(); s?.start?.(); } else clipSync?.stop(); };
  const onDisc = (e) => { if (mine(e)) close(); };
  ipcMain.on('rd:view-input', onInput); ipcMain.on('rd:view-kf', onKf); ipcMain.on('rd:view-clip', onClip); ipcMain.on('rd:view-clip-enabled', onClipEnabled); ipcMain.on('rd:view-disconnect', onDisc); ipcMain.on('rd:view-page-ready', onPageReady); ipcMain.on('rd:view-fatal', onFatalMsg); ipcMain.on('rd:view-log', onPageLog);
  let firstChunk = false;
  stream.onFrame((f) => {
    if (closed || win.isDestroyed()) return;
    if (f.type === R.FRAME.CLIP) { if (clipOn && f.payload.length <= R.MAX_CLIP_TEXT_BYTES) { try { clipSync?.receive(Buffer.from(f.payload)); } catch { /* clipboard write failed: ignore */ } } else if (clipOn) console.warn(`rd clip: ${f.payload.length} bytes received, skipped`); return; }
    if (f.type === R.FRAME.END) {   // the host says why it is hanging up, just before it closes the stream
      try { hostReason = String(JSON.parse(Buffer.from(f.payload).toString()).reason || ''); } catch { hostReason = ''; }
      log('viewer', 'host-end-frame', { reason: hostReason, haveVideo }); return;
    }
    if (f.type === R.FRAME.VIDEO_CONFIG) {
      let cfg = null; try { cfg = JSON.parse(Buffer.from(f.payload).toString()); } catch { log('viewer', 'config-bad', {}); return; }
      log('viewer', 'config-received', { codec: cfg.codec, w: cfg.w, h: cfg.h });
      haveVideo = true; watchdog?.noteConfig(); replay.onConfig(cfg);
    } else if (f.type === R.FRAME.VIDEO_CHUNK) { haveVideo = true; if (!firstChunk) { firstChunk = true; log('viewer', 'first-chunk-received', { bytes: f.payload.length }); watchdog?.done(); } const p = Buffer.from(f.payload); win.webContents.send('rd:view-chunk', p[0] === 1, p.readDoubleBE(1), new Uint8Array(p.subarray(9))); }
  });
  stream.onClose?.(() => {
    log('viewer', 'stream-closed', { errorShown, haveVideo, hostReason });
    if (errorShown || closed) return;   // keep a shown error readable
    if (haveVideo) { close(); return; }
    // closed before the first config/frame: this is a failure, not the person leaving. Keep the window and say so.
    let handled = false; try { handled = onEarlyClose?.({ hostReason }) === true; } catch { /* ignore */ }
    if (!handled) showError('closed', '');
  });
  function close() {
    if (closed) return; closed = true; clipSync?.stop();
    for (const [c, fn] of [['rd:view-input', onInput], ['rd:view-kf', onKf], ['rd:view-clip', onClip], ['rd:view-clip-enabled', onClipEnabled], ['rd:view-disconnect', onDisc], ['rd:view-page-ready', onPageReady], ['rd:view-fatal', onFatalMsg], ['rd:view-log', onPageLog]]) ipcMain.removeListener(c, fn);
    watchdog?.done();
    try { stream.close(); } catch { /* gone */ }
    try { if (!win.isDestroyed()) win.destroy(); } catch { /* gone */ }
    onClosed?.();
  }
  win.on('closed', close);
  try { await win.loadFile(path.join(RENDERER, 'rd-viewer.html')); } catch (e) { close(); throw e; }   // do not leak the poller, IPC listeners, stream and window
  watchdog = createVideoWatchdog({ ms: noVideoMs, onTimeout: (stage) => { if (errorShown) return; log('viewer', 'timeout', { stage }); showError(stage, ''); try { onNoVideo?.(stage); } catch { /* ignore */ } } });
  if (firstChunk) watchdog.done();
  toPage('rd:view-ready', { clip: clipOn, clipAvail, strings });
  return { close, win, showError, hadVideo: () => haveVideo };
}

/** deps: { link, dht() , electron, userData, notify(msg) }. connect(pub, name) -> { ok, reason? } */
function createViewer(deps) {
  const { link, electron, userData } = deps;
  const audit = auditLogger(require('path').join(userData, 'link'));
  const log = deps.log || debugLogger(require('path').join(userData, 'link'));
  const t = deps.T || ((k) => k);
  const strings = () => Object.fromEntries(['connecting', 'waiting', 'connected', 'clipOn', 'clipOff', 'disconnect', 'errorNoConfig', 'errorNoFrame', 'errorDecoder', 'errorConnect', 'errorHost', 'errorClosed', 'title'].map((k) => [k, t(`main.rd.viewer.${k}`)]));
  let live = null; let connecting = false;
  const reasonText = (reason) => { const k = { 'capture-failed': 'reasonCapture', auth: 'reasonAuth', idle: 'reasonIdle', revoked: 'reasonRevoked', 'host-user': 'reasonHostUser', busy: 'reasonBusy' }[reason]; return t(`main.rd.viewer.${k || 'errorClosed'}`); };
  const finish = (reason) => { if (!live) return; const s = live; live = null; audit('end', { id: s.id, peer: s.peer, role: 'viewer', reason }); s.close(); };
  link.on('rd-end', ({ id, role, reason }) => {
    if (role !== 'viewer' || live?.id !== id) return;
    if (live.early) {   // the stream already closed before any video: the control plane now tells us why
      const s = live; live = null; clearTimeout(s.earlyTimer); log('viewer', 'early-close-reason', { id, reason }); audit('end', { id, peer: s.peer, role: 'viewer', reason: reason === 'capture-failed' ? reason : 'error', hostReason: reason });
      s.showError('host', reasonText(reason)); return;
    }
    if (reason === 'capture-failed' && live.showError) {   // keep the window so the person can read why; Disconnect closes it
      const s = live; live = null; log('viewer', 'host-capture-failed', { id }); audit('end', { id, peer: s.peer, role: 'viewer', reason }); s.showError('host', t('main.rd.viewer.reasonCapture')); return;
    }
    log('viewer', 'session-end', { id, reason }); finish(reason);
  });
  async function connect(pub, name, view, opts = {}) {
    if (live || connecting) return { ok: false, reason: 'busy' };
    connecting = true;   // taken before the first await: two fast connects cannot both open a session
    try { return await open(pub, name, view, opts); } finally { connecting = false; }
  }
  async function open(pub, name, view, opts) {
    const wish = opts.clip !== false;
    log('viewer', 'rd-open', { peer: name });
    const r = await link.rdOpen(pub, { want: { input: true, clip: wish, os: process.platform }, view });
    log('viewer', 'rd-open-result', { ok: r.ok, reason: r.reason });
    if (!r.ok) return r;
    const clip = wish && r.accept.clip !== false;
    try {
      const stream = await require('./rd-stream').connectStream({ dht: deps.dht(), keyPair: link.keyPair, server: r.accept.server, token: r.accept.token });
      log('viewer', 'stream-open', { id: r.id });
      /** @type {{ id: string, hostReason: any } | null} */ let pendingEarly = null;
      const earlyClose = (id, hostReason) => {
        if (live?.id !== id) { pendingEarly = { id, hostReason }; return false; }   // closed while the window was still loading: replayed once the session is registered
        const s = live; log('viewer', 'early-close', { id, hostReason });
        const finalize = (why) => { if (live?.id !== id) return; live = null; audit('end', { id, peer: s.peer, role: 'viewer', reason: 'error', hostReason: why || null }); link.rdEnd(id, 'error'); };
        s.showError('host', reasonText(hostReason));
        if (hostReason) { finalize(hostReason); return true; }
        s.early = true; s.earlyTimer = setTimeout(() => finalize(null), deps.earlyGraceMs ?? 1500); s.earlyTimer.unref?.();   // an older host only tells us over the control plane
        return true;
      };
      const endFailed = () => { if (live?.id === r.id) { const id = r.id; const peer = live.peer; live = null; audit('end', { id, peer, role: 'viewer', reason: 'error' }); link.rdEnd(id, 'error'); } };   // the window stays open to show the reason
      const v = await openViewer({ stream, electron, title: name, hostOs: r.accept.os, clip, strings: strings(), log, noVideoMs: deps.noVideoMs, onNoVideo: endFailed, onFatal: endFailed, onEarlyClose: ({ hostReason }) => earlyClose(r.id, hostReason), onClosed: () => { if (live?.id === r.id) { const id = r.id; const early = live.early; clearTimeout(live.earlyTimer); live = null; const reason = early ? 'error' : 'user'; audit('end', { id, peer: name, role: 'viewer', reason }); link.rdEnd(id, reason); } } });
      live = { id: r.id, peer: name, close: v.close, showError: v.showError, early: false, earlyTimer: null };
      const pe = pendingEarly; if (pe && pe.id === r.id) earlyClose(r.id, pe.hostReason);
      audit('start', { id: r.id, peer: name, pub: String(pub).slice(0, 32), role: 'viewer' });
      return { ok: true };
    } catch (e) { log('viewer', 'connect-failed', { message: String(e?.message || e) }); link.rdEnd(r.id, 'error'); return { ok: false, reason: 'error' }; }
  }
  return { connect, active: () => Boolean(live || connecting), end: () => { if (live) link.rdEnd(live.id, 'user'); } };
}
module.exports = { openViewer, createViewer };
