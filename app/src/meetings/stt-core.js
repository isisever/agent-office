// Meetings transcription: the pure parts (no Electron, no IO beyond reading WAV headers from buffers). Tested with
// node --test app/test/meetings-stt-core.test.cjs. Model table with pinned revisions, whisper-server arguments, WAV
// slicing, verbose_json parsing, channel merge with bleed dedupe, hallucination filter, prompt sanitizing, language pick.
'use strict';
const path = require('node:path');
const VC = require('../voice-core.js');

const SAMPLE_RATE = VC.SAMPLE_RATE;
const BYTES_PER_SEC = SAMPLE_RATE * 2;
const SLICE_SEC = 600;          // 10 minutes per request
const OVERLAP_SEC = 2;
/** One 10-minute slice takes about 4-5 minutes at RTF 0.44; the voice request timeout (2 min) is far too short. */
const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;
const AUTO_WINDOW_SEC = 30;
const AUTO_WINDOW_COUNT = 5;
const AUTO_SHORT_COUNT = 3;
const AUTO_SHORT_MIN_SEC = 10;
const MAX_PROMPT = 600;

// Pinned from the Hugging Face LFS index (x-linked-size / lfs.oid of the tree API at these revisions); never computed
// from a download. The meeting model lives in the same repo and revision as the voice models.
const MODEL_REVISION = '5359861c739e955e79d9a303bcbc70fb988958b1';
/** ggml-org/whisper-vad is a different repo from the models above, so it has its own revision. */
const VAD_REVISION = '9ffd54a1e1ee413ddf265af9913beaf518d1639b';

/** `dir`: 'meetings' = userData/meetings-models, 'voice' = the voice input's folder (the "fast" option, shared). */
const MODELS = {
  'large-v3': { file: 'ggml-large-v3.bin', size: 3095033483, sha256: '64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2', repo: 'ggerganov/whisper.cpp', revision: MODEL_REVISION, dir: 'meetings' },
  'large-v3-turbo-q5_0': { file: VC.MODELS['large-v3-turbo-q5_0'].file, size: VC.MODELS['large-v3-turbo-q5_0'].size, sha256: VC.MODELS['large-v3-turbo-q5_0'].sha256, repo: 'ggerganov/whisper.cpp', revision: VC.HF_REVISION, dir: 'voice' },
};
const VAD_MODEL = { id: 'silero-v5.1.2', file: 'ggml-silero-v5.1.2.bin', size: 885098, sha256: '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf', repo: 'ggml-org/whisper-vad', revision: VAD_REVISION, dir: 'meetings' };
const DEFAULT_MODEL = 'large-v3';
const FAST_MODEL = 'large-v3-turbo-q5_0';
const LANGS = ['auto', 'tr', 'en'];

const modelUrl = (m) => `https://huggingface.co/${m.repo}/resolve/${m.revision}/${m.file}`;

/** whisper-server's argument list for meetings (no shell, no -nt: segment times are needed). */
function serverArgs({ modelPath, vadPath, host = '127.0.0.1', port = 8080, lang = 'auto', threads }) {
  const sock = host.endsWith('.sock');
  if (!sock && host !== '127.0.0.1') throw new Error('host');
  if (sock && !path.isAbsolute(host)) throw new Error('host');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('port');
  if (!LANGS.includes(lang)) throw new Error('lang');
  const args = ['-m', modelPath, '--host', host, '--port', String(port)];
  if (vadPath) args.push('--vad', '-vm', vadPath);
  args.push('-l', lang, '-t', String(Math.max(1, Math.min(8, (threads | 0) || 4))));
  return args;
}

/** The initial prompt: control characters and newlines flattened, trimmed, capped (a vocabulary hint, not instructions). */
function sanitizePrompt(p) {
  // eslint-disable-next-line no-control-regex
  return String(p == null ? '' : p).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PROMPT);
}

/** Finds the `fmt ` and `data` chunks of a PCM16 mono 16 kHz WAV; { dataOffset, dataBytes }. */
function parseWav(buf, fileSize = buf.length) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a wav');
  let pos = 12; let fmt = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    let size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(pos + 8), channels: buf.readUInt16LE(pos + 10), rate: buf.readUInt32LE(pos + 12), bits: buf.readUInt16LE(pos + 22) };
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16 || fmt.rate !== SAMPLE_RATE) throw new Error('wav format');
      size = Math.min(size, fileSize - (pos + 8));   // a recording cut short keeps a header that claims more
      return { dataOffset: pos + 8, dataBytes: size - (size % 2) };
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

/**
 * Slices of `durationSec`: SLICE_SEC long, each later one starting OVERLAP_SEC before the previous one ended.
 * → [{ index, startSec, endSec, startByte, endByte }] (byte offsets are into the PCM data, 2-byte aligned).
 */
function slices(durationSec, sliceSec = SLICE_SEC, overlapSec = OVERLAP_SEC) {
  const out = [];
  if (!(durationSec > 0)) return out;
  let start = 0;
  for (let i = 0; ; i++) {
    const end = Math.min(durationSec, start + sliceSec);
    out.push({ index: i, startSec: start, endSec: end, startByte: Math.floor(start * SAMPLE_RATE) * 2, endByte: Math.floor(end * SAMPLE_RATE) * 2 });
    if (end >= durationSec) break;
    start = end - overlapSec;
  }
  return out;
}

/** whisper-server verbose_json → { language, segments: [{ start, end, text }] } shifted by `offsetSec` (original time). */
function parseVerbose(json, offsetSec = 0) {
  if (!json || typeof json !== 'object') throw new Error('not whisper-server');
  const raw = Array.isArray(json.segments) ? json.segments : [];
  const segments = [];
  for (const s of raw) {
    const text = String(s?.text ?? '').replace(/\s+/g, ' ').trim();
    const start = Number(s?.start); const end = Number(s?.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    segments.push({ start: round(start + offsetSec), end: round(Math.max(end, start) + offsetSec), text });
  }
  if (!segments.length && typeof json.text === 'string' && json.text.trim()) {
    // no segment list at all: one segment covering the slice, so the text is not lost
    const dur = Number(json.duration);
    segments.push({ start: round(offsetSec), end: round(offsetSec + (Number.isFinite(dur) ? dur : 0)), text: json.text.replace(/\s+/g, ' ').trim() });
  }
  const language = String(json.language || json.detected_language || '').toLowerCase() || null;
  return { language, segments };
}
const round = (n) => Math.round(n * 1000) / 1000;

/** Segments of a later slice that start inside the overlap belong to the earlier slice: keep the earlier slice's. */
function dropOverlap(segments, sliceStartSec, overlapSec = OVERLAP_SEC) {
  return segments.filter((s) => s.start >= sliceStartSec + overlapSec);
}

// Phrases whisper invents on silence or noise (normalized: lowercase, no punctuation).
const SILENCE_PHRASES = [
  'altyazı mk', 'altyazı m k', 'altyazı', 'izlediğiniz için teşekkürler', 'izlediğiniz için teşekkür ederim', 'abone olmayı unutmayın',
  'thank you for watching', 'thanks for watching', 'thank you', 'please subscribe', 'subtitles by the amaraorg community', 'blank_audio', 'blank audio', 'music', 'müzik', 'silence', 'bye',
];
const norm = (t) => String(t).toLowerCase().replace(/[[\]()]/g, ' ').replace(/[^\p{L}\p{N}\s_]/gu, '').replace(/\s+/g, ' ').trim();

/** Drops silence phrases and any segment that repeats the previous one verbatim 3 or more times in a row. */
function filterHallucinations(segments) {
  const out = [];
  let prev = null; let run = 0;
  for (const s of segments) {
    const n = norm(s.text);
    if (!n || SILENCE_PHRASES.includes(n)) continue;
    if (n === prev) run++; else { prev = n; run = 1; }
    if (run >= 3) continue;   // the 3rd and later verbatim repeats
    out.push(s);
  }
  return out;
}

const words = (t) => norm(t).split(' ').filter(Boolean);

/** Does `a` (a mic segment) repeat `b` (a system segment): time overlap >= 50 % of a's duration and word overlap >= 0.6. */
function isBleed(a, b) {
  const dur = a.end - a.start;
  if (!(dur > 0)) return false;
  const ov = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  if (ov < dur * 0.5) return false;
  const wa = words(a.text); const wb = new Set(words(b.text));
  if (!wa.length) return false;
  return wa.filter((w) => wb.has(w)).length / wa.length >= 0.6;
}

/**
 * mic + system segments → one list sorted by start, ids s1.., `ch` set, bleed marked `dup: true` (kept, hidden by the
 * view). With one channel it is a pass-through (still sorted and numbered). Inputs are not modified.
 */
function mergeChannels(mic, system) {
  const m = (mic || []).map((s) => ({ ...s, ch: 'mic' }));
  const sy = (system || []).map((s) => ({ ...s, ch: 'system' }));
  if (m.length && sy.length) for (const a of m) if (sy.some((b) => isBleed(a, b))) a.dup = true;
  return [...m, ...sy].sort((a, b) => a.start - b.start || a.end - b.end || (a.ch === 'mic' ? -1 : 1)).map((s, i) => ({ id: `s${i + 1}`, ...s }));
}

/** Same as mergeChannels for the phone: one channel, `ch` = 'phone'. */
function phoneSegments(segments) {
  return (segments || []).map((s) => ({ ...s, ch: 'phone' })).sort((a, b) => a.start - b.start).map((s, i) => ({ id: `s${i + 1}`, ...s }));
}

/** First time (seconds) a PCM16 buffer has speech: an energy gate over 100 ms frames (3 frames in a row), or null. */
function firstSpeechSec(pcm, { frameMs = 100, rms = 600, run = 3 } = {}) {
  const frame = Math.floor((SAMPLE_RATE * frameMs) / 1000);
  const n = Math.floor(pcm.length / 2 / frame);
  let streak = 0;
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = 0; i < frame; i++) { const v = pcm.readInt16LE((f * frame + i) * 2); sum += v * v; }
    if (Math.sqrt(sum / frame) >= rms) { if (++streak >= run) return ((f - run + 1) * frame) / SAMPLE_RATE; } else streak = 0;
  }
  return null;
}

/**
 * Language detection window: the first AUTO_WINDOW_SEC that contain speech in ANY channel (not simply the first 30 s of
 * the mic, which is often silence). `channels` = [{ ch, pcm }] → { ch, startSec, endSec } or null when nobody spoke.
 */
function autoWindow(channels, windowSec = AUTO_WINDOW_SEC) {
  let best = null;
  for (const c of channels) {
    const t = firstSpeechSec(c.pcm);
    if (t == null) continue;
    if (!best || t < best.startSec) {
      const total = c.pcm.length / 2 / SAMPLE_RATE;
      const startSec = Math.max(0, Math.min(t - 0.5, Math.max(0, total - windowSec)));
      best = { ch: c.ch, startSec, endSec: Math.min(total, startSec + windowSec) };
    }
  }
  return best;
}

/**
 * Detection windows spread over the whole recording: one per equal part (at most AUTO_WINDOW_COUNT, one per minute),
 * so an English greeting or demo at the start cannot decide the language of an hour of Turkish. Short recordings get
 * up to AUTO_SHORT_COUNT shorter windows (at least AUTO_SHORT_MIN_SEC each).
 */
function autoWindowParts(durationSec) {
  const total = Number(durationSec) || 0;
  const n = Math.max(1, Math.min(AUTO_WINDOW_COUNT, Math.floor(total / 60)), Math.min(AUTO_SHORT_COUNT, Math.floor(total / AUTO_SHORT_MIN_SEC)));
  const len = total / n;
  return Array.from({ length: n }, (_, i) => ({ startSec: i * len, endSec: (i + 1) * len }));
}

/** PCM byte offset of a time in seconds, aligned to a 16-bit sample. */
const byteAt = (sec) => Math.floor(sec * SAMPLE_RATE) * 2;
/** Bytes of a part that are searched for speech (at most one slice long). */
const partRange = (part) => ({ from: byteAt(part.startSec), to: byteAt(Math.min(part.endSec, part.startSec + SLICE_SEC)) });
/** Bytes of a detection window found inside a part; the window times are relative to the part's first byte. */
const windowRange = (partFrom, w) => ({ from: partFrom + byteAt(w.startSec), to: partFrom + byteAt(w.endSec) });

/** Majority of the per-window detections; a tie or no 'tr' / 'en' vote falls back to the UI language. */
function voteLanguage(detections, uiLang) {
  const codes = (detections || []).map(langCode);
  const tr = codes.filter((d) => d === 'tr').length;
  const en = codes.filter((d) => d === 'en').length;
  if (tr !== en) return tr > en ? 'tr' : 'en';
  return uiLang === 'en' ? 'en' : 'tr';
}

/** Normalizes a detected language name/code to 'tr' | 'en' | other code. */
function langCode(d) {
  const s = String(d || '').toLowerCase();
  if (s === 'turkish') return 'tr';
  if (s === 'english') return 'en';
  return s;
}

/** The language for all slices: the setting when fixed; else the detection (a third language → tr/en per the UI language). */
function resolveLanguage(setting, detected, uiLang) {
  if (setting === 'tr' || setting === 'en') return setting;
  const d = langCode(detected);
  if (d === 'tr' || d === 'en') return d;
  return VC.retryLanguage('auto', detected || 'xx', uiLang) || (uiLang === 'tr' ? 'tr' : 'en');
}

/** The language of a meeting's notes: the transcript's, else a detected or chosen one, else the app UI language. */
function meetingLanguage(transcript, meta, uiLang) {
  for (const v of [transcript?.lang, meta?.detectedLang, meta?.lang]) {
    const code = langCode(v);
    if (code && code !== 'auto') return code;
  }
  return uiLang === 'en' ? 'en' : 'tr';
}

/** The transcript.json document. */
function buildTranscript({ model, lang, segments }) {
  return { v: 1, model, lang, segments };
}

module.exports = {
  SAMPLE_RATE, BYTES_PER_SEC, SLICE_SEC, OVERLAP_SEC, REQUEST_TIMEOUT_MS, AUTO_WINDOW_SEC, MODEL_REVISION, VAD_REVISION, MODELS, VAD_MODEL, DEFAULT_MODEL, FAST_MODEL, LANGS,
  modelUrl, serverArgs, sanitizePrompt, parseWav, slices, parseVerbose, dropOverlap, filterHallucinations, isBleed, mergeChannels, phoneSegments,
  firstSpeechSec, autoWindow, autoWindowParts, partRange, windowRange, voteLanguage, meetingLanguage, langCode, resolveLanguage, buildTranscript,
};
