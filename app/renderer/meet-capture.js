/* global AudioContext, AudioWorkletNode */
// Hidden capture page (Meetings). Mic and system loopback each go through the voice AudioWorklet (16 kHz PCM16, ~100 ms
// blocks) to main (meet-cap:*). Main drives it with executeJavaScript (a user gesture): meetStart / meetPause / meetStop.
const CHANNELS = ['mic', 'system'];
const cap = () => /** @type {any} */ (window).meetCap;

/** @type {AudioContext | null} */
let ctx = null;
let paused = false;
let t0 = 0;
/** @type {Record<string, { node: AudioWorkletNode, stream: MediaStream, started: boolean }>} */
const taps = {};
const lastDb = { mic: -120, system: -120 };
/** @type {ReturnType<typeof setInterval> | null} */
let levelTimer = null;

const dbOf = (/** @type {Int16Array} */ pcm) => {
  let s = 0;
  for (let i = 0; i < pcm.length; i++) { const v = pcm[i] / 32768; s += v * v; }
  return 20 * Math.log10(Math.sqrt(s / Math.max(1, pcm.length)) + 1e-9);
};

async function tap(/** @type {string} */ ch, /** @type {MediaStream} */ stream) {
  const c = /** @type {AudioContext} */ (ctx);
  // a mono downmix before the worklet (it reads only channel 0): the stereo loopback keeps both sides
  const node = new AudioWorkletNode(c, 'voice-capture', { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
  const mute = c.createGain();
  mute.gain.value = 0;   // the graph must pull the worklet; nothing is played
  c.createMediaStreamSource(stream).connect(node);
  node.connect(mute).connect(c.destination);
  const entry = { node, stream, started: false };
  taps[ch] = entry;
  node.port.onmessage = (e) => {
    if (!(e.data instanceof ArrayBuffer)) return;
    const pcm = new Int16Array(e.data);
    lastDb[/** @type {'mic' | 'system'} */ (ch)] = dbOf(pcm);
    if (paused) return;
    if (!entry.started) {
      entry.started = true;
      const blockMs = (pcm.length / 16000) * 1000;
      // the channel's own start, measured from the common t0, so main can pad the later one with silence
      cap().startOffset({ ch, startOffsetMs: Math.max(0, Math.round(performance.now() - t0 - blockMs)) });
    }
    cap().pcm(ch, e.data);
  };
}

/** Start both channels. Resolves { mic, system } with 'ok' | 'denied' | 'error'. */
async function meetStart() {
  const out = { mic: 'error', system: 'denied' };
  ctx = new AudioContext();
  await ctx.resume();   // runs inside the executeJavaScript user gesture; autoplayPolicy covers the rest
  await ctx.audioWorklet.addModule(new URL('./voice-worklet.js', import.meta.url).href);
  t0 = performance.now();
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await tap('mic', mic);
    out.mic = 'ok';
  } catch (e) {
    out.mic = e && /** @type {Error} */ (e).name === 'NotAllowedError' ? 'denied' : 'error';
    return out;
  }
  try {
    const disp = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    disp.getVideoTracks().forEach((t) => { t.stop(); disp.removeTrack(t); });
    if (!disp.getAudioTracks().length) throw new Error('no system audio track');
    await tap('system', disp);
    out.system = 'ok';
  } catch {
    out.system = 'denied';
  }
  levelTimer = setInterval(() => cap().level({ mic: lastDb.mic, system: lastDb.system }), 100);
  return out;
}

function meetPause(/** @type {boolean} */ on) { paused = !!on; return true; }

/** Flush the worklets' last partial blocks, then release everything. */
async function meetStop() {
  paused = false;
  if (levelTimer) clearInterval(levelTimer);
  levelTimer = null;
  await Promise.all(CHANNELS.map((ch) => {
    const t = taps[ch];
    if (!t) return null;
    return new Promise((resolve) => {
      const prev = t.node.port.onmessage;
      const done = setTimeout(resolve, 500);
      t.node.port.onmessage = (e) => {
        if (e.data === 'flushed') { clearTimeout(done); resolve(undefined); return; }
        if (prev) prev.call(t.node.port, e);
      };
      t.node.port.postMessage('flush');
    });
  }));
  for (const ch of CHANNELS) if (taps[ch]) taps[ch].stream.getTracks().forEach((tr) => tr.stop());
  if (ctx) await ctx.close().catch(() => {});
  ctx = null;
  return true;
}

Object.assign(window, { meetStart, meetPause, meetStop });
