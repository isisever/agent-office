// Viewer: VideoDecoder -> canvas (scale to fit by CSS), pointer/keyboard -> normalised input events.
'use strict';
const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('c')); const ctx = canvas.getContext('2d'); const statusEl = document.getElementById('status');
let decoder = null; let needKey = true;
let S = {};   // localized strings from the main process (ready payload)
const tr = (k, fb) => S[k] || fb;
const discBtn = document.getElementById('disc');
discBtn.addEventListener('click', () => window.rd.send('rd:view-disconnect'));
const rdLog = (event, fields) => window.rd.send('rd:view-log', event, fields || {});
let lastCfgKey = '';
let failed = false;
window.rd.on('rd:view-config', async (cfg) => {
  const key = `${cfg.codec}|${cfg.w}|${cfg.h}`;
  if (key === lastCfgKey && decoder?.state === 'configured') return;   // the host re-sends the config on every keyframe request: never reset for an identical one
  let supported = false;
  try { supported = Boolean((await VideoDecoder.isConfigSupported({ codec: cfg.codec, codedWidth: cfg.w, codedHeight: cfg.h })).supported); } catch { supported = false; }
  if (!supported) { failed = true; rdLog('decoder-unsupported', { codec: cfg.codec }); statusEl.textContent = tr('errorDecoder', 'This computer cannot decode the remote screen video.'); window.rd.send('rd:view-fatal'); return; }
  lastCfgKey = key;
  canvas.width = cfg.w; canvas.height = cfg.h;
  decoder?.close?.();
  decoder = new VideoDecoder({ output: (f) => { decoded++; ctx.drawImage(f, 0, 0, canvas.width, canvas.height); f.close(); if (!failed) statusEl.textContent = tr('connected', 'Connected'); }, error: (e) => { rdLog('decoder-error', { msg: String(e?.message || e) }); needKey = true; kfGate.reset(); requestKeyframe(); } });
  decoder.configure({ codec: cfg.codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' });
  needKey = true; kfGate.reset(); requestKeyframe(); canvas.focus();
});
window.rd.on('rd:view-error', (e) => { failed = true; const k = { 'no-config': 'errorNoConfig', 'no-frame': 'errorNoFrame', closed: 'errorClosed', host: 'errorHost' }[e?.code]; statusEl.textContent = (k && tr(k, '')) || e?.detail || tr('errorConnect', 'Could not connect'); if (e?.code === 'host' && e.detail) statusEl.textContent = e.detail; });
window.rd.on('rd:view-chunk', (key, ts, data) => {
  if (!decoder || decoder.state !== 'configured') return;
  chunksIn++; bytesIn += data?.byteLength || 0; if (key) keysIn++;
  if (needKey && !key) { requestKeyframe(); return; } if (key) kfGate.got(); needKey = false;   // backed-off retry: a swallowed request can never freeze the video
  if (decoder.decodeQueueSize > MAX_DECODE_QUEUE && !key) { dropped++; needKey = true; requestKeyframe(); return; }   // behind: drop the delta (the chain is broken, so wait for a keyframe) instead of showing stale video
  try { decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data })); } catch { needKey = true; kfGate.reset(); requestKeyframe(); }
});
const MAX_DECODE_QUEUE = 3;
let dropped = 0; let decoded = 0; let kfReqs = 0; let keysIn = 0; let chunksIn = 0; let bytesIn = 0;
const kfGate = /** @type {any} */ (window).rdPointer.createKeyframeGate();
const requestKeyframe = () => { if (kfGate.request()) { kfReqs++; window.rd.send('rd:view-kf'); } };
// Measured stats for rd-debug.log every 2 s: input rate and decoder backlog.
setInterval(() => { const s = pointer.takeStats(); if (s.moves || s.other || dropped || kfReqs || chunksIn > 4) rdLog('stats', { moves: s.moves, movesSent: s.sent, otherInput: s.other, decodeQueue: decoder?.decodeQueueSize ?? -1, decoded, dropped, chunksIn, keysIn, kbps: Math.round(bytesIn * 8 / 2000), kfReqs, secs: 2 }); decoded = 0; dropped = 0; chunksIn = 0; keysIn = 0; bytesIn = 0; kfReqs = 0; }, 2000);
const heldButtons = new Set();   // released on blur so nothing stays stuck on the host
const rawSend = (e) => window.rd.send('rd:view-input', e);
const pointer = /** @type {any} */ (window).rdPointer.createPointerCoalescer(rawSend, (fn) => window.rdPointer.scheduleFrame(fn, requestAnimationFrame, setTimeout));
const send = (e) => pointer.event(e);   // every non-move event flushes the pending move first
const norm = (ev) => { const r = canvas.getBoundingClientRect(); return { x: ((ev.clientX - r.left) / r.width) * 65535, y: ((ev.clientY - r.top) / r.height) * 65535 }; };
canvas.addEventListener('pointermove', (ev) => { const p = norm(ev); pointer.move(p.x, p.y); });   // latest position per animation frame
canvas.addEventListener('pointerdown', (ev) => { canvas.focus(); try { canvas.setPointerCapture(ev.pointerId); } catch { /* ignore */ } heldButtons.add(ev.button); send({ k: 'move', ...norm(ev) }); send({ k: 'button', down: true, b: ev.button }); });
canvas.addEventListener('pointerup', (ev) => { heldButtons.delete(ev.button); try { canvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ } send({ k: 'button', down: false, b: ev.button }); });
canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); send({ k: 'wheel', dx: Math.round(ev.deltaX), dy: Math.round(ev.deltaY) }); }, { passive: false });
// Keyboard: see rd-keys.js (text vs key codes, AltGr, held-back Alt/Control).
const keys = /** @type {any} */ (window).rdKeys.createKeyFilter(send);
canvas.addEventListener('keydown', (ev) => { ev.preventDefault(); keys.down(ev); });
canvas.addEventListener('keyup', (ev) => { ev.preventDefault(); keys.up(ev); });
canvas.addEventListener('paste', (ev) => { if (!clipOn) return; const t = ev.clipboardData?.getData('text/plain'); if (t) window.rd.send('rd:view-clip', t); });
canvas.addEventListener('blur', () => {
  keys.blur();
  for (const b of heldButtons) send({ k: 'button', down: false, b });
  heldButtons.clear();
});

// Clipboard switch in the toolbar: off stops both directions for this session (the main process enforces it).
let clipOn = true; let clipAvail = true;
const clipBtn = document.getElementById('clip');
const showClip = () => { clipBtn.textContent = clipOn ? tr('clipOn', 'Clipboard: on') : tr('clipOff', 'Clipboard: off'); };
clipBtn.addEventListener('click', () => { clipOn = !clipOn && clipAvail; showClip(); window.rd.send('rd:view-clip-enabled', clipOn); canvas.focus(); });
// The real initial state comes from the main process: the viewer's wish combined with the host's grant.
window.rd.on('rd:view-ready', (st) => {
  S = st?.strings || {};
  if (S.title) document.title = S.title;
  discBtn.textContent = tr('disconnect', 'Disconnect');
  if (!failed && !decoder) statusEl.textContent = tr('waiting', 'Waiting for video…');
  clipOn = st?.clip !== false; clipAvail = st?.clipAvail !== false; /** @type {any} */ (clipBtn).disabled = !clipAvail; showClip(); });
window.rd.send('rd:view-page-ready');
