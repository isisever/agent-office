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
const heldKeys = new Map(); const heldButtons = new Set();   // released on blur so nothing stays stuck on the host
const send = (e) => window.rd.send('rd:view-input', e);
const norm = (ev) => { const r = canvas.getBoundingClientRect(); return { x: ((ev.clientX - r.left) / r.width) * 65535, y: ((ev.clientY - r.top) / r.height) * 65535 }; };
canvas.addEventListener('pointermove', (ev) => send({ k: 'move', ...norm(ev) }));
canvas.addEventListener('pointerdown', (ev) => { canvas.focus(); try { canvas.setPointerCapture(ev.pointerId); } catch { /* ignore */ } heldButtons.add(ev.button); send({ k: 'move', ...norm(ev) }); send({ k: 'button', down: true, b: ev.button }); });
canvas.addEventListener('pointerup', (ev) => { heldButtons.delete(ev.button); try { canvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ } send({ k: 'button', down: false, b: ev.button }); });
canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); send({ k: 'wheel', dx: Math.round(ev.deltaX), dy: Math.round(ev.deltaY) }); }, { passive: false });
const mods = (ev) => (ev.shiftKey ? 1 : 0) | (ev.ctrlKey ? 2 : 0) | (ev.altKey ? 4 : 0) | (ev.metaKey ? 8 : 0);
// Printable characters without ctrl/meta travel as text (layout independent: Turkish letters); everything else as a key code.
// AltGr (reported as Ctrl+Alt on Windows) also produces text; AltGraph itself is never sent as a key.
const altGr = (ev) => ev.key === 'AltGraph' || (ev.ctrlKey && ev.altKey && ev.getModifierState?.('AltGraph'));
const isText = (ev) => ev.key.length === 1 && !ev.metaKey && (!ev.ctrlKey || altGr(ev));
canvas.addEventListener('keydown', (ev) => { ev.preventDefault(); if (ev.key === 'AltGraph') return; if (isText(ev)) send({ k: 'text', text: ev.key }); else { heldKeys.set(ev.code, mods(ev)); send({ k: 'key', down: true, code: ev.code, mods: mods(ev) }); } });
canvas.addEventListener('keyup', (ev) => { ev.preventDefault(); if (ev.key === 'AltGraph') return; heldKeys.delete(ev.code); if (!isText(ev)) send({ k: 'key', down: false, code: ev.code, mods: mods(ev) }); });
canvas.addEventListener('paste', (ev) => { const t = ev.clipboardData?.getData('text/plain'); if (t) window.rd.send('rd:view-clip', t); });
canvas.addEventListener('blur', () => {
  for (const code of heldKeys.keys()) send({ k: 'key', down: false, code, mods: 0 });
  for (const b of heldButtons) send({ k: 'button', down: false, b });
  heldKeys.clear(); heldButtons.clear();
});
