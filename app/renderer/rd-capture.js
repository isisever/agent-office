/* global VideoFrame */
// Hidden capture window: desktop track -> VideoEncoder (hardware H.264 preferred, VP8 fallback) -> main process.
'use strict';
let encoder = null; let forceKey = true; let reader = null;
let reencode = null;   // set once capturing: encodes the last frame again right now
let lastImmediateKey = 0;
window.rd.on('rd:cap-kf', () => { forceKey = true; const t = Date.now(); if (t - lastImmediateKey >= 1000) { lastImmediateKey = t; reencode?.(true); } });   // at most one immediate keyframe per second, otherwise the next frame carries it   // a still screen delivers no frames: do not wait for one
const report = (stage, e) => { const message = e && e.name ? `${e.name}: ${e.message}` : String(e?.message || e); try { window.rd.send('rd:cap-error', { stage, message }); } catch { /* bridge gone */ } };
const note = (event, fields) => { try { window.rd.send('rd:cap-log', event, fields); } catch { /* bridge gone */ } };
window.rd.on('rd:cap-start', async (opts) => {
  try { await capture(opts); } catch (e) { report(stage, e); }
});
let stage = 'start';
async function capture({ sourceId, maxFps, idleMs = 1000, bitrate, maxWidth, maxHeight }) {
  stage = 'getUserMedia';
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: /** @type {any} */ ({ mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxFrameRate: maxFps, ...(maxWidth ? { maxWidth, maxHeight } : {}) } }) });
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('no video track');
  const { width, height } = track.getSettings();
  note('getUserMedia-ok', { width, height, label: String(track.label || '').slice(0, 60) });
  stage = 'encoder';
  const w = width & ~1; const h = height & ~1;
  /** @type {any[]} */ const tries = [{ codec: 'avc1.640033', avc: { format: 'annexb' }, hardwareAcceleration: 'prefer-hardware' }, { codec: 'avc1.640033', avc: { format: 'annexb' } }, { codec: /** @type {any} */ (window).rdPointer.h264BaselineCodec(w, h, maxFps), avc: { format: 'annexb' } }, { codec: 'vp8' }];
  /** @type {any} */ let chosen = null;
  for (const t of tries) { /** @type {any} */ const cfg = { ...t, width: w, height: h, bitrate, framerate: maxFps, latencyMode: 'realtime' }; try { const ok = (await VideoEncoder.isConfigSupported(cfg)).supported; note('encoder-probe', { codec: t.codec, hw: t.hardwareAcceleration || 'default', supported: ok }); if (ok) { chosen = cfg; break; } } catch (e) { note('encoder-probe', { codec: t.codec, error: String(e?.message || e) }); } }
  if (!chosen) throw new Error('no encoder');
  const st = { framesIn: 0, skipped: 0, encoded: 0, keys: 0, bytes: 0, encMs: 0, encMax: 0, recoveries: 0 }; const started = new Map();   // frame timestamp -> encode start, for the encode time
  const recovery = window.rdRecover.createRecovery({ max: 3, windowMs: 10000 });
  // Builds a fresh encoder. Encoder errors are usually transient (driver hiccup, GPU reset, minimized window): rebuild and carry on.
  const makeEncoder = () => {
    const enc = new VideoEncoder({ output: (chunk) => { if (enc !== encoder) return; const t0 = started.get(chunk.timestamp); if (t0 !== undefined) { started.delete(chunk.timestamp); const ms = performance.now() - t0; st.encMs += ms; if (ms > st.encMax) st.encMax = ms; } st.encoded++; st.bytes += chunk.byteLength; if (chunk.type === 'key') st.keys++; const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); window.rd.send('rd:cap-chunk', chunk.type === 'key', chunk.timestamp, b); }, error: (e) => { if (enc === encoder) recover('encoder-runtime', e); } });
    enc.configure(chosen);
    return enc;
  };
  // Returns true when the encoder was rebuilt; false when failures are repeated and the session must end.
  const recover = (where, e) => {
    for (;;) {
      st.recoveries++;
      if (recovery.failure() === 'fatal') { console.error('encoder', e); report(where, e); const dead = encoder; encoder = null; started.clear(); try { dead?.close(); } catch { /* already closed */ } return false; }
      note('encoder-recover', { where, message: String(e?.message || e).slice(0, 120), recoveries: st.recoveries });
      const old = encoder; encoder = null; started.clear();
      try { old?.close(); } catch { /* already closed */ }
      try { chosen = window.rdRecover.nextEncoderConfig(chosen); encoder = makeEncoder(); forceKey = true; note('encoder-chosen', { codec: chosen.codec, hw: chosen.hardwareAcceleration || 'default', rebuilt: true }); return true; } catch (e2) { e = e2; where = 'encoder-rebuild'; }
    }
  };
  encoder = makeEncoder();
  note('encoder-chosen', { codec: chosen.codec, hw: chosen.hardwareAcceleration || 'default', w, h });
  stage = 'capture';
  window.rd.send('rd:cap-config', { codec: chosen.codec, w, h });
  console.log(`rd capture encoder: ${chosen.codec} hardware=${chosen.hardwareAcceleration === 'prefer-hardware' ? 'preferred' : 'software'} ${w}x${h} bitrate=${Math.round(bitrate)} fps<=${maxFps}`);   // debug: which encoder tier was chosen
  reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  let n = 0; let lastEnc = Date.now(); let lastEncAt = Date.now(); let lastFrame = null; let heldLostLogged = false;
  // Damage-driven capture delivers nothing while the screen is still: re-encode the last frame about every idleMs so the viewer never stalls.
  const encodeOne = (f, keyFrame) => { if (!encoder) return; started.set(f.timestamp, performance.now()); if (started.size > 64) started.delete(started.keys().next().value); try { encoder.encode(f, { keyFrame }); } catch (e) { recover('encode', e); } };
  reencode = (now) => {
    if (!lastFrame || !encoder || (!now && Date.now() - lastEnc < idleMs) || encoder.encodeQueueSize > 3) return;
    let f; try { f = new VideoFrame(lastFrame, { timestamp: lastFrame.timestamp + (Date.now() - lastEncAt) * 1000 + 1 }); } catch (e) { if (!heldLostLogged) { heldLostLogged = true; note('held-frame-lost', { message: String(e?.message || e).slice(0, 120) }); } return; }   // held frame unusable: try again next tick, never end the session for it
    try { lastFrame.close(); } catch { /* already closed */ } lastFrame = f; lastEncAt = Date.now(); const k = forceKey; forceKey = false; encodeOne(f, k); lastEnc = lastEncAt;
  };
  const idleTimer = setInterval(() => reencode(false), Math.max(100, idleMs / 4));
  // Measured every 2 s into the host rd-debug.log: frames from the screen, frames skipped behind the encoder, encode time, output size.
  const statsTimer = setInterval(() => { note('capture-stats', { recoveries: st.recoveries, fpsIn: Math.round(st.framesIn / 2), skipped: st.skipped, encodedPerSec: Math.round(st.encoded / 2), keys: st.keys, kbps: Math.round(st.bytes * 8 / 2000), avgEncMs: st.encoded ? Math.round(st.encMs / st.encoded * 10) / 10 : 0, maxEncMs: Math.round(st.encMax), encodeQueue: encoder?.encodeQueueSize ?? -1, secs: 2 }); Object.assign(st, { framesIn: 0, skipped: 0, encoded: 0, keys: 0, bytes: 0, encMs: 0, encMax: 0 }); }, 2000);   // emitted even at 0 fps in: a stalled track must show in the log
  // A stall is not an end. Only a track that really ended (screen gone, source lost) ends the session, after a grace period.
  track.addEventListener('ended', () => { note('track-ended', {}); setTimeout(() => { if (track.readyState === 'ended') report('track-ended', new Error('screen track ended')); }, 5000); });
  window.addEventListener('beforeunload', () => { clearInterval(idleTimer); clearInterval(statsTimer); });
  for (;;) {
    const { value: frame, done } = await reader.read();
    if (done) { note('reader-done', {}); break; }   // keep the timers: the held frame keeps being re-encoded, a finished track never ends the session
    st.framesIn++;
    try { lastFrame?.close(); } catch { /* already closed */ } lastFrame = frame.clone(); lastEnc = lastEncAt = Date.now();
    if (!encoder || encoder.encodeQueueSize > 3) { st.skipped++; frame.close(); continue; }   // never queue behind a slow encoder: latency over completeness
    const key = forceKey || n % 240 === 0; forceKey = false; n++;
    encodeOne(frame, key); frame.close();
  }
}
