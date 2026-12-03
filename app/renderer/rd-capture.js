/* global VideoFrame */
// Hidden capture window: desktop track -> VideoEncoder (hardware H.264 preferred, VP8 fallback) -> main process.
'use strict';
let encoder = null; let forceKey = true; let reader = null;
window.rd.on('rd:cap-kf', () => { forceKey = true; });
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
  encoder = new VideoEncoder({ output: (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); window.rd.send('rd:cap-chunk', chunk.type === 'key', chunk.timestamp, b); }, error: (e) => { console.error('encoder', e); report('encoder-runtime', e); } });
  encoder.configure(chosen);
  note('encoder-chosen', { codec: chosen.codec, hw: chosen.hardwareAcceleration || 'default', w, h });
  stage = 'capture';
  window.rd.send('rd:cap-config', { codec: chosen.codec, w, h });
  console.log(`rd capture encoder: ${chosen.codec} hardware=${chosen.hardwareAcceleration === 'prefer-hardware' ? 'preferred' : 'software'} ${w}x${h} bitrate=${Math.round(bitrate)} fps<=${maxFps}`);   // debug: which encoder tier was chosen
  reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  let n = 0; let lastEnc = Date.now(); let lastEncAt = Date.now(); let lastFrame = null;
  // Damage-driven capture delivers nothing while the screen is still: re-encode the last frame about every idleMs so the viewer never stalls.
  const idleTimer = setInterval(() => {
    if (!lastFrame || !encoder || Date.now() - lastEnc < idleMs || encoder.encodeQueueSize > 3) return;
    try { const f = new VideoFrame(lastFrame, { timestamp: lastFrame.timestamp + (Date.now() - lastEncAt) * 1000 }); lastFrame.close(); lastFrame = f; lastEncAt = Date.now(); encoder.encode(f, { keyFrame: forceKey }); forceKey = false; lastEnc = lastEncAt; } catch { /* frame closed or encoder gone */ }
  }, Math.max(100, idleMs / 4));
  window.addEventListener('beforeunload', () => clearInterval(idleTimer));
  for (;;) {
    const { value: frame, done } = await reader.read();
    if (done) { clearInterval(idleTimer); break; }
    try { lastFrame?.close(); } catch { /* already closed */ } lastFrame = frame.clone(); lastEnc = lastEncAt = Date.now();
    if (encoder.encodeQueueSize > 3) { frame.close(); continue; }   // never queue behind a slow encoder: latency over completeness
    const key = forceKey || n % 240 === 0; forceKey = false; n++;
    encoder.encode(frame, { keyFrame: key }); frame.close();
  }
}
