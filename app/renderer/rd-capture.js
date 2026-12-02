// Hidden capture window: desktop track -> VideoEncoder (hardware H.264 preferred, VP8 fallback) -> main process.
'use strict';
let encoder = null; let forceKey = true; let reader = null;
window.rd.on('rd:cap-kf', () => { forceKey = true; });
window.rd.on('rd:cap-start', async ({ sourceId, maxFps, bitrate }) => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: /** @type {any} */ ({ mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxFrameRate: maxFps } }) });
  const track = stream.getVideoTracks()[0];
  const { width, height } = track.getSettings();
  const w = width & ~1; const h = height & ~1;
  /** @type {any[]} */ const tries = [{ codec: 'avc1.640033', avc: { format: 'annexb' }, hardwareAcceleration: 'prefer-hardware' }, { codec: 'avc1.640033', avc: { format: 'annexb' } }, { codec: 'vp8' }];
  /** @type {any} */ let chosen = null;
  for (const t of tries) { /** @type {any} */ const cfg = { ...t, width: w, height: h, bitrate, framerate: maxFps, latencyMode: 'realtime' }; try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) { chosen = cfg; break; } } catch { /* next */ } }
  if (!chosen) throw new Error('no encoder');
  encoder = new VideoEncoder({ output: (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); window.rd.send('rd:cap-chunk', chunk.type === 'key', chunk.timestamp, b); }, error: (e) => console.error('encoder', e) });
  encoder.configure(chosen);
  window.rd.send('rd:cap-config', { codec: chosen.codec, w, h });
  reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  let n = 0;
  for (;;) {
    const { value: frame, done } = await reader.read();
    if (done) break;
    if (encoder.encodeQueueSize > 3) { frame.close(); continue; }   // never queue behind a slow encoder: latency over completeness
    const key = forceKey || n % 90 === 0; forceKey = false; n++;
    encoder.encode(frame, { keyFrame: key }); frame.close();
  }
});
