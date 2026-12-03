// Viewer: VideoDecoder -> canvas (scale to fit by CSS), pointer/keyboard -> normalised input events.
'use strict';
const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('c')); const ctx = canvas.getContext('2d'); const statusEl = document.getElementById('status');
let decoder = null; let needKey = true;
document.getElementById('disc').addEventListener('click', () => window.rd.send('rd:view-disconnect'));
window.rd.on('rd:view-config', (cfg) => {
  canvas.width = cfg.w; canvas.height = cfg.h;
  decoder?.close?.();
  decoder = new VideoDecoder({ output: (f) => { ctx.drawImage(f, 0, 0, canvas.width, canvas.height); f.close(); statusEl.textContent = 'Connected'; }, error: () => { needKey = true; window.rd.send('rd:view-kf'); } });
  decoder.configure({ codec: cfg.codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' });
  needKey = true; window.rd.send('rd:view-kf'); canvas.focus();
});
window.rd.on('rd:view-chunk', (key, ts, data) => {
  if (!decoder || decoder.state !== 'configured') return;
  if (needKey && !key) return; needKey = false;
  if (decoder.decodeQueueSize > 8 && !key) return;   // drop delta frames when behind; next keyframe heals
  try { decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data })); } catch { needKey = true; window.rd.send('rd:view-kf'); }
});
const heldButtons = new Set();   // released on blur so nothing stays stuck on the host
const send = (e) => window.rd.send('rd:view-input', e);
const norm = (ev) => { const r = canvas.getBoundingClientRect(); return { x: ((ev.clientX - r.left) / r.width) * 65535, y: ((ev.clientY - r.top) / r.height) * 65535 }; };
canvas.addEventListener('pointermove', (ev) => send({ k: 'move', ...norm(ev) }));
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
const showClip = () => { clipBtn.textContent = clipOn ? 'Clipboard: on' : 'Clipboard: off'; };
clipBtn.addEventListener('click', () => { clipOn = !clipOn && clipAvail; showClip(); window.rd.send('rd:view-clip-enabled', clipOn); canvas.focus(); });
// The real initial state comes from the main process: the viewer's wish combined with the host's grant.
window.rd.on('rd:view-ready', (st) => { clipOn = st?.clip !== false; clipAvail = st?.clipAvail !== false; /** @type {any} */ (clipBtn).disabled = !clipAvail; showClip(); });
