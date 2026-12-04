'use strict';
// v3.212 Remote desktop, controlled side (main process). startCapture() owns the hidden capture window that encodes the
// primary display and pushes frames onto the stream; createHost() ties it to the link (rd-open -> accept/deny), the
// always-on banner, the tray item and the audit log. Input and clipboard go to ./rd-session (real injection + clipboard); ./rd-input-stub stays the no-op default for tests and the loopback.
const path = require('path');
const fs = require('fs');
const R = require('./rd-core');
const inputStub = require('./rd-input-stub');
const { debugLogger, HOST_CONFIG_MS } = require('./rd-diag');

const RENDERER = path.join(__dirname, '..', 'renderer');
const webPrefs = () => ({ preload: path.join(RENDERER, 'rd-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false });

const AUDIT_MAX_BYTES = 1024 * 1024;
const KF_MIN_MS = 500;      // keyframe requests are expensive: at most one per 500 ms
const CLIP_MIN_MS = 250;
const CLIP_MAX = R.MAX_CLIP_TEXT_BYTES;    // clipboard frames: at most four per second

/**
 * Audit log: JSON lines in rd-audit.jsonl (mode 0600, rotated to rd-audit.jsonl.1 at 1 MB). No frame data, no keystrokes.
 * audit(event, fields) writes { ts, ev, ...fields }.
 */
function auditLogger(dir, maxBytes = AUDIT_MAX_BYTES) {
  const file = path.join(dir, 'rd-audit.jsonl');
  return (ev, fields = {}) => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, `${file}.1`); } catch { /* no file yet */ }
      fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), ev, ...fields })}\n`, { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    } catch { /* best effort */ }
  };
}
const fingerprint = (pub) => String(pub || '').slice(0, 32);   // hex of the first 16 bytes of the device key

/**
 * Capture the primary display and stream it. stream = rd-stream session { send, onFrame, close }.
 * @returns {Promise<{ stop(): void, displays: any[] }>}
 */
const CAPTURE_MAX_WIDTH = 1920;   // wider screens are scaled down for the stream; input is normalised 0..65535 so mapping is unaffected
const CAPTURE_FPS = 60;
/** Encoder size cap, frame rate and bitrate for a captured display of w x h physical pixels. */
function captureParams(w, h) {
  const k = Math.min(1, CAPTURE_MAX_WIDTH / Math.max(1, w));
  const outW = Math.max(2, Math.round(w * k)); const outH = Math.max(2, Math.round(h * k));
  return { maxFps: CAPTURE_FPS, maxWidth: outW, maxHeight: outH, bitrate: Math.min(8e6, Math.max(2e6, outW * outH * CAPTURE_FPS * 0.06)) };
}
async function startCapture({ stream, electron, input = inputStub, onEnd, onError, log = /** @type {(...a: any[]) => void} */ (() => {}), configMs = HOST_CONFIG_MS }) {
  const { BrowserWindow, desktopCapturer, ipcMain, screen } = electron;
  const disp = screen.getPrimaryDisplay();
  const sf = disp.scaleFactor || 1;
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
  log('host', 'capture-sources', { count: sources.length, chosen: src ? String(src.id) : null, display: String(disp.id) });
  if (!src) throw new Error('no-screen');
  const win = new BrowserWindow({ show: false, width: 320, height: 200, webPreferences: webPrefs() });
  const wid = win.webContents.id;
  const limiter = new R.InputLimiter();
  let inputN = 0; let inputDropped = 0;
  const statsTimer = setInterval(() => { if (inputN || inputDropped) log('host', 'input-stats', { perSec: Math.round(inputN / 2), dropped: inputDropped }); inputN = 0; inputDropped = 0; const g = gov.takeStats(); if (sentChunks > 4 || g.dropped || gov.isWaiting()) {   // an idle screen sends about one chunk a second: not worth a log line
 log('host', 'send-stats', { chunksPerSec: Math.round(sentChunks / 2), kbps: Math.round(sentBytes * 8 / 2000), queuedMaxKB: Math.round(g.queuedMax / 1024), droppedBackpressure: g.dropped, waitingKey: gov.isWaiting() }); } sentChunks = 0; sentBytes = 0; }, 2000); statsTimer.unref?.();
  const gov = R.createSendGovernor(); let sentChunks = 0; let sentBytes = 0;
  let stopped = false; let lastKf = 0; let lastCfg = null; let chunks = 0; let chunkBytes = 0;
  let cfgTimer = null;
  const mine = (e) => e.sender.id === wid;
  const fail = (stage, message) => { if (stopped) return; log('host', 'capture-error', { stage, message }); console.error(`rd capture ${stage}: ${message}`); try { onError?.(stage, message); } catch { /* ended */ } };
  const onCfg = (e, cfg) => {
    if (!mine(e)) return;
    if (cfgTimer) { clearTimeout(cfgTimer); cfgTimer = null; }
    lastCfg = Buffer.from(JSON.stringify({ codec: cfg.codec, w: cfg.w, h: cfg.h }));
    log('host', 'config-sent', { codec: cfg.codec, w: cfg.w, h: cfg.h });
    stream.send(R.FRAME.VIDEO_CONFIG, lastCfg);
  };
  const onCapErr = (e, info) => { if (mine(e)) fail(String(info?.stage || 'unknown'), String(info?.message || '')); };
  const onCapLog = (e, event, fields) => { if (mine(e)) log('host', String(event), fields && typeof fields === 'object' ? fields : {}); };
  const requestKey = () => { const now = Date.now(); if (now - lastKf >= KF_MIN_MS) { lastKf = now; try { win.webContents.send('rd:cap-kf'); } catch { /* window gone */ } } };
  const onChunk = (e, key, ts, data) => {
    if (!mine(e) || stopped) return;
    if (chunks++ === 0) log('host', 'first-frame-sent', { key: Boolean(key), bytes: data?.byteLength || 0 });
    chunkBytes += data?.byteLength || 0;
    const d = gov.decide(Boolean(key), typeof stream.queued === 'function' ? stream.queued() : 0);
    if (d.wantKey) requestKey();
    if (!d.send) return;   // transport behind: drop the delta, the next keyframe heals
    sentChunks++; sentBytes += data?.byteLength || 0;
    const head = Buffer.alloc(9); head[0] = key ? 1 : 0; head.writeDoubleBE(Number(ts) || 0, 1);
    try { stream.send(R.FRAME.VIDEO_CHUNK, Buffer.concat([head, Buffer.from(data)])); } catch { gov.markBroken(); requestKey(); /* frame too large or stream busy: dropped, next keyframe heals */ }
  };
  ipcMain.on('rd:cap-config', onCfg); ipcMain.on('rd:cap-chunk', onChunk); ipcMain.on('rd:cap-error', onCapErr); ipcMain.on('rd:cap-log', onCapLog);
  stream.onFrame((f) => {
    if (stopped) return;
    if (f.type === R.FRAME.INPUT) { inputN++; if (!limiter.take()) { inputDropped++; return; } const evt = R.unpackInput(Buffer.from(f.payload)); if (evt) { try { input.onInputEvent(evt); } catch (e) { console.error('rd input:', e.message); } } }
    else if (f.type === R.FRAME.KF_REQUEST) { if (lastCfg) { try { stream.send(R.FRAME.VIDEO_CONFIG, lastCfg); } catch { /* closed */ } } requestKey(); }
    else if (f.type === R.FRAME.CLIP) { const text = Buffer.from(f.payload).toString('utf8'); try { input.onClipboard(text); } catch (e) { console.error('rd clip:', e.message); } }
  });
  await win.loadFile(path.join(RENDERER, 'rd-capture.html'));
  win.webContents.on('render-process-gone', (_e, d) => fail('renderer-gone', String(d?.reason || 'gone')));
  win.webContents.send('rd:cap-start', { sourceId: src.id, ...captureParams(disp.size.width * sf, disp.size.height * sf), idleMs: R.IDLE_REPEAT_MS });
  cfgTimer = setTimeout(() => { cfgTimer = null; if (!lastCfg) fail('no-config', `capture sent no video config within ${configMs} ms`); }, configMs);
  cfgTimer.unref?.();
  log('host', 'capture-start', { sourceId: String(src.id), w: disp.size.width, h: disp.size.height, scale: sf });
  const stop = () => {
    if (stopped) return; stopped = true;
    if (cfgTimer) { clearTimeout(cfgTimer); cfgTimer = null; }
    log('host', 'capture-stop', { chunks, chunkBytes });
    ipcMain.removeListener('rd:cap-config', onCfg); ipcMain.removeListener('rd:cap-chunk', onChunk); ipcMain.removeListener('rd:cap-error', onCapErr); ipcMain.removeListener('rd:cap-log', onCapLog);
    try { win.destroy(); } catch { /* gone */ }
    try { stream.close(); } catch { /* gone */ }
    clearInterval(statsTimer);
    try { input.stop?.(); } catch { /* gone */ }
    onEnd?.();
  };
  return { stop, displays: [{ id: 0, w: Math.round(disp.size.width * sf), h: Math.round(disp.size.height * sf), scale: sf }] };
}

/** The always-on "Being controlled by" strip: not closable, no focus steal. */
function openBanner({ BrowserWindow, screen }, name, onDisconnect, ipcMain, labels = {}, onGone = () => {}) {
  const wa = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({ x: wa.x + Math.round(wa.width / 2) - 230, y: wa.y, width: 460, height: 36, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, closable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, transparent: false, webPreferences: webPrefs() });
  win.setAlwaysOnTop(true, 'screen-saver');
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* not on every OS */ }
  win.loadFile(path.join(RENDERER, 'rd-banner.html'), { query: { name, msg: labels.msg || `Being controlled by ${name}`, btn: labels.btn || 'Disconnect' } }).then(() => win.showInactive());
  const on = (e) => { if (e.sender.id === win.webContents.id) onDisconnect(); };
  ipcMain.on('rd:banner-disconnect', on);
  win.on('close', (e) => { if (!win.forceClose) e.preventDefault(); });
  const gone = () => { if (!win.forceClose) onGone(); };   // crash or destruction we did not ask for ends the session
  win.on('closed', gone); win.webContents.on('render-process-gone', gone);   // cannot be hidden by the controller or the user
  return () => { ipcMain.removeListener('rd:banner-disconnect', on); win.forceClose = true; try { win.destroy(); } catch { /* gone */ } };
}

/**
 * Glue for the app: link 'rd-open' -> permission checks -> stream + capture + banner + tray; link 'rd-end' tears down.
 * deps: { link, dht() -> HyperDHT, electron, userData, t(key, vars), setTrayItem(label|null, onClick), openSetup(kind), perms() -> {screen, accessibility} }
 */
function createHost(deps) {
  const { link, electron, userData, t } = deps;
  const audit = deps.audit || auditLogger(path.join(userData, 'link'));   // spec: userData/link/rd-audit.jsonl
  const baseLog = deps.log || debugLogger(path.join(userData, 'link'));   // userData/link/rd-debug.log
  let lastCaptureStats = null;   // newest capture-stats line from the capture window: written with every session end
  const log = (src, event, fields) => { if (event === 'capture-stats') lastCaptureStats = fields; return baseLog(src, event, fields); };
  let live = null;   // { id, peer, stats, stop, closeBanner, closeServer }
  let opening = null;   // id of an rd-open still preparing its stream: also counts as busy
  const finish = (reason) => {
    if (!live) return; const s = live; live = null;
    audit('end', { id: s.id, peer: s.peer, pub: s.pub, role: 'host', reason, ...s.stats });
    log('host', 'session-end', { id: s.id, reason, ...s.stats, lastCaptureStats });
    lastCaptureStats = null;
    if (reason === 'offline') console.error(`rd: session ${s.id} with ${s.peer} ended: peer link dropped (offline)`);
    try { s.closeServer(reason); } catch { /* ended */ } try { s.stop(); } catch { /* ended */ } try { s.closeBanner(); } catch { /* ended */ }   // closeServer first: it writes the END reason before stop() can destroy the socket
    deps.setTrayItem(null);
  };
  link.on('rd-open', async ({ device, id, want, accept, deny: rawDeny }) => {
    const deny = (reason) => { audit('deny', { id, peer: device?.name, pub: fingerprint(device?.pub), role: 'host', reason }); return rawDeny(reason); };
    log('host', 'rd-open', { id, peer: device?.name, want });
    if (live || opening) return deny('busy');   // never replace a live (or still opening) session: it would be orphaned
    opening = id;
    try {
      const p = deps.perms();
      if (p.screen !== 'granted') { deps.openSetup('screen'); return deny('no-screen-permission'); }
      const wantInput = want?.input !== false;
      if (wantInput && p.accessibility !== true) { deps.openSetup('accessibility'); return deny('no-accessibility'); }
      const shareClip = want?.clip !== false && deps.shareClipboard?.(device) !== false;   // controller asks AND the host setting allows
      const clipAllowed = () => shareClip && deps.shareClipboard?.(device) !== false;   // re-read on every frame: the host switch can flip mid-session
      const stats = { bytesOut: 0, bytesIn: 0, inputEvents: 0, clipIn: 0, clipOut: 0 };
      let sess = null; let closeBanner = () => {}; let inner = null;   // inner: the input/clipboard sink, stopped even while startCapture is still pending
      const hostStream = deps.hostStream || require('./rd-stream').hostStream;
      const hs = await hostStream({ dht: deps.dht(), controllerPub: device.pub,
        onSession: async (raw) => {
          log('host', 'stream-session', { id });
          // count what crosses the stream (sizes only)
          const stream = { send: (type, payload) => { if (type === R.FRAME.CLIP && !clipAllowed()) return; stats.bytesOut += payload.length; if (type === R.FRAME.CLIP) stats.clipOut++; return raw.send(type, payload); }, onFrame: (fn) => raw.onFrame((f) => { stats.bytesIn += f.payload.length; fn(f); }), close: raw.close };   // every inbound frame counts (input, clipboard, key frames)
          try {
            // the banner comes FIRST: no input is accepted before the controlled person can see (and end) the session
            closeBanner = openBanner(electron, device.name, () => link.rdEnd(id, 'host-user'), electron.ipcMain, { msg: t('rd.beingControlled', { name: device.name }), btn: t('rd.disconnect') }, () => { if (live?.id === id) link.rdEnd(id, 'host-user'); });
            deps.setTrayItem(t('rd.beingControlled', { name: device.name }), () => link.rdEnd(id, 'host-user'));
            inner = deps.input || (deps.createHostInput || require('./rd-session').createHostInput)({ electron, stream, log: (event, fields) => log('host', event, fields), viewerOs: want?.os, allowInput: wantInput, shareClip, clipAllowed, onClipSkip: (bytes, max) => { const n = Date.now(); if (n - lastSkipOut < CLIP_MIN_MS) return; lastSkipOut = n; audit('clip-skipped', { id, role: 'host', dir: 'out', bytes, max }); } });
            let lastClip = 0; let lastSkipOut = 0;
            if (wantInput && inner.available === false) audit('input-unavailable', { id, role: 'host', reason: inner.inputReason || 'missing-module' });   // fail soft: stream and clipboard still work
            const input = {
              onInputEvent: (e) => { if (!wantInput || (link.rdStillAllowed && !link.rdStillAllowed(id))) return; stats.inputEvents++; inner.onInputEvent(e); },
              onClipboard: (text) => {
                if (!clipAllowed()) return;
                const now = Date.now(); if (now - lastClip < CLIP_MIN_MS || (link.rdStillAllowed && !link.rdStillAllowed(id))) return;
                lastClip = now;   // every clip that passes the permission check spends the rate limit, oversize ones included
                const bytes = Buffer.byteLength(String(text));
                if (bytes > CLIP_MAX) { audit('clip-skipped', { id, role: 'host', dir: 'in', bytes, max: CLIP_MAX }); return; }   // after rate limit and permission: a flood cannot push out start/deny lines
                stats.clipIn++; inner.onClipboard(text);
              },
              stop: () => inner.stop?.(),
              setSink: (s) => inner.setSink?.(s),
            };
            const cap = await (deps.startCapture || startCapture)({ stream, electron, input, onEnd: () => { if (live?.id === id) link.rdEnd(id, 'error'); }, log, onError: () => { if (live?.id === id) link.rdEnd(id, 'capture-failed'); } });
            // the session may have ended (banner Disconnect, viewer close, revoke) while capture was starting: nothing owns the capture now
            if (live?.id !== id) { try { cap.stop(); } catch { /* gone */ } try { inner?.stop?.(); } catch { /* gone */ } return; }
            sess = cap;
          } catch (e) {
            console.error('rd capture:', e.message); log('host', 'capture-error', { stage: 'start', message: e.message });
            try { inner?.stop?.(); } catch { /* gone */ }   // startCapture threw: the clipboard poller must not outlive the failed session
            link.rdEnd(id, 'capture-failed');
          }
        },
        onIdle: () => { if (live?.id === id) link.rdEnd(id, 'idle'); },
        // The media socket closing is NOT proof the peer link dropped: a viewer-initiated disconnect closes the socket just before its
        // control-plane rd-end ('user') arrives. Wait a short grace; if nothing ended the session, 'offline' only when the peer link is really gone.
        onReject: (why) => log('host', 'stream-rejected', { id, why }),
        onClose: () => { log('host', 'stream-closed', { id, live: live?.id === id }); setTimeout(() => { if (live?.id !== id) return; const up = typeof link.isOnline === 'function' ? link.isOnline(device.pub) : Boolean(link.conns?.has?.(device.pub)); link.rdEnd(id, up ? 'error' : 'offline'); }, deps.closeGraceMs ?? 1500).unref?.(); },
        onExpire: () => { if (live?.id === id) link.rdEnd(id, 'error'); } });
      const disp = electron.screen.getPrimaryDisplay(); const sf = disp.scaleFactor || 1;
      if (opening === id) opening = null;
      live = { id, peer: device.name, pub: fingerprint(device.pub), stats, stop: () => { if (sess) sess.stop(); else inner?.stop?.(); }, closeBanner: () => closeBanner(), closeServer: hs.close };
      if (!accept({ server: hs.server, token: hs.token, os: process.platform, clip: shareClip, displays: [{ id: 0, w: Math.round(disp.size.width * sf), h: Math.round(disp.size.height * sf), scale: sf }] })) { finish('revoked'); return; }
      audit('start', { id, peer: device.name, pub: fingerprint(device.pub), role: 'host', input: wantInput, clip: shareClip });
      log('host', 'accepted', { id, server: String(hs.server).slice(0, 12) });
    } catch (e) { console.error('rd-open:', e.message); deny('off'); } finally { if (opening === id) opening = null; }
  });
  // refusals the link itself made (not paired, paused, switch off, busy, rate limited) never reach rd-open: audit them here
  link.on('rd-denied', ({ device, id, reason }) => audit('deny', { id, peer: device?.name, pub: fingerprint(device?.pub), role: 'host', reason }));
  link.on('rd-end', ({ id, role, reason }) => { if (role === 'host' && live?.id === id) finish(reason); });
  return { end: (reason = 'host-user') => { if (live) link.rdEnd(live.id, reason); }, active: () => Boolean(live) };
}

module.exports = { captureParams, startCapture, openBanner, createHost, auditLogger, fingerprint, debugLogger };
