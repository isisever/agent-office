'use strict';
// Local speaker diarization for Meetings (system.wav only; mic.wav is always "me").
// sherpa-onnx-node: pyannote segmentation-3.0 (int8) + 3D-Speaker ERes2Net embeddings, both run offline.
// The native call is synchronous and takes minutes, so it runs in a child process (this file with `--worker`),
// never inside the Electron main process. Everything here except the worker is safe to require without sherpa.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const AU = require('./audio.js');

/**
 * Clustering threshold used when the user gives no speaker count. The spike (21 min Teams call, telephone quality)
 * measured 0.5 (sherpa default) -> 60 speakers, 0.8 -> 13, 0.9 -> 7, while a fixed count of 3 gave a stable split.
 * No threshold recovers the true count, so 0.9 is the most conservative sane value (fewest false speakers); the
 * speaker-count field and "run again" are the real fix, and tiny clusters are merged away in `assignSpeakers`.
 */
const AUTO_THRESHOLD = 0.9;
/** Auto mode: a cluster with less than this share of the total speech is merged into its temporal neighbour. */
const MIN_SHARE = 0.05;
const MAX_SPEAKERS = 12;

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
/** Files live in the meetings-models folder next to the whisper model. `archiveFile` is extracted to `file` with the system tar. */
const MODELS = {
  segmentation: { file: 'diarize-segmentation-3.0.int8.onnx', size: 1540506, url: `${RELEASES}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`, archiveSize: 6958444, archiveSha256: '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488', member: 'sherpa-onnx-pyannote-segmentation-3-0/model.int8.onnx' },
  embedding: { file: 'diarize-3dspeaker-eres2net-base-16k.onnx', size: 39593762, url: `${RELEASES}/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx`, archiveSize: 39593762, archiveSha256: 'f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498' },
};

/** Sum of the overlap between [a0,a1] and [b0,b1] in seconds (0 when disjoint). */
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * Raw sherpa turns [{ start, end, speaker }] -> turns with speaker ids 1..n ordered by total talk time (1 = talks most).
 * In auto mode (`merge`) clusters below MIN_SHARE of the speech are folded into the nearest earlier/later turn of a big cluster.
 */
function normalizeTurns(turns, { merge = false } = {}) {
  const list = (Array.isArray(turns) ? turns : []).filter((t) => t && Number.isFinite(t.start) && Number.isFinite(t.end) && t.end > t.start && Number.isInteger(t.speaker))
    .map((t) => ({ start: t.start, end: t.end, speaker: t.speaker })).sort((a, b) => a.start - b.start);
  const talk = (ts) => { const m = new Map(); for (const t of ts) m.set(t.speaker, (m.get(t.speaker) || 0) + t.end - t.start); return m; };
  if (merge && list.length) {
    const total = [...talk(list).values()].reduce((a, b) => a + b, 0);
    const big = new Set([...talk(list)].filter(([, d]) => d / total >= MIN_SHARE).map(([k]) => k));
    if (big.size && big.size < new Set(list.map((t) => t.speaker)).size) {
      const bigTurns = list.filter((t) => big.has(t.speaker));
      for (const t of list) {
        if (big.has(t.speaker)) continue;
        const mid = (t.start + t.end) / 2;
        let best = bigTurns[0]; let bd = Infinity;
        for (const b of bigTurns) { const d = mid < b.start ? b.start - mid : mid > b.end ? mid - b.end : 0; if (d < bd) { bd = d; best = b; } }
        t.speaker = best.speaker;
      }
    }
  }
  const order = [...talk(list)].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return list.map((t) => ({ start: t.start, end: t.end, spk: order.indexOf(t.speaker) + 1 }));
}

/**
 * Writes `spk` (1..n) onto the system-channel segments of a transcript by maximum overlap with the turns.
 * Mic/phone segments and segments with no overlapping turn carry no `spk`; a stale `spk` is always removed first.
 * Returns a new transcript object; the input is not changed.
 */
function assignSpeakers(transcript, turns) {
  const segments = (Array.isArray(transcript?.segments) ? transcript.segments : []).map((s) => {
    const { spk: _old, ...rest } = s || {};
    if (!s || s.ch !== 'system') return rest;
    const acc = new Map();
    for (const t of turns || []) {
      const o = overlap(s.start, s.end, t.start, t.end);
      if (o > 0) acc.set(t.spk, (acc.get(t.spk) || 0) + o);
    }
    let best = 0; let bo = 0;
    for (const [k, o] of acc) if (o > bo || (o === bo && k < best)) { best = k; bo = o; }
    return best ? { ...rest, spk: best } : rest;
  });
  return { ...transcript, segments };
}

/** Speaker ids present on the system segments, ascending. */
const speakersIn = (transcript) => [...new Set((transcript?.segments || []).filter((s) => s?.ch === 'system' && Number.isInteger(s.spk)).map((s) => s.spk))].sort((a, b) => a - b);

/** Valid explicit speaker count or null (auto). */
function cleanCount(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= MAX_SPEAKERS ? n : null;
}

/**
 * createDiarizer({ userData, deps }): { present(), download(onProgress), run(dir, { numSpeakers, onProgress }) }
 *   deps (tests): { getStream, extract(archive, member, dest), worker(wavPath, { modelDir, numSpeakers }) -> raw turns, modelsDir }
 * `run` resolves to normalized turns [{ start, end, spk }], or null when the models cannot be fetched or there is no system.wav.
 */
/** Live diarization worker processes, so app quit can kill them. */
const LIVE_WORKERS = new Set();
function killWorkers() { for (const c of [...LIVE_WORKERS]) { try { c.kill('SIGKILL'); } catch { /* already gone */ } } LIVE_WORKERS.clear(); }

/** Generous worker timeout: max(10 min, 1.5x audio duration); the duration comes from the 16 kHz mono 16-bit WAV size. */
function workerTimeoutMs(wav, override) {
  if (Number.isFinite(override) && override > 0) return override;
  let seconds = 0;
  try { seconds = Math.max(0, fs.statSync(wav).size - 44) / 32000; } catch { /* unknown size: use the floor */ }
  return Math.max(10 * 60000, Math.round(seconds * 1.5 * 1000));
}

function createDiarizer({ userData, deps = /** @type {any} */ ({}) }) {
  const modelsDir = deps.modelsDir || path.join(userData, 'meetings-models');
  const fileOf = (k) => path.join(modelsDir, MODELS[k].file);
  const have = (k) => { try { return fs.statSync(fileOf(k)).size === MODELS[k].size; } catch { return false; } };
  const present = () => Object.keys(MODELS).every(have);
  const extract = deps.extract || ((archive, member, dest) => new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(path.dirname(dest), '.extract-'));
    childProcess.execFile('tar', ['-xjf', archive, '-C', tmp, member], { shell: false, timeout: 120000, windowsHide: true }, (err) => {
      try { if (err) throw err; fs.renameSync(path.join(tmp, member), dest); resolve(undefined); } catch (e) { reject(e); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });
  }));
  let downloading = null;

  async function fetchOne(k, onProgress) {
    const m = MODELS[k];
    if (have(k)) return;
    const getStream = deps.getStream || require('./stt.js').getStream;
    fs.mkdirSync(modelsDir, { recursive: true });
    const raw = m.member ? path.join(modelsDir, `${m.file}.archive`) : `${fileOf(k)}.part`;
    const part = m.member ? `${raw}.part` : raw;
    const res = await getStream(m.url, {});
    if (res.status !== 200) { res.stream.resume(); throw new Error(`download: HTTP ${res.status}`); }
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(part, { mode: 0o600 });
    let got = 0;
    try {
      for await (const chunk of res.stream) {
        const b = Buffer.from(chunk); hash.update(b); got += b.length;
        if (!out.write(b)) await new Promise((r) => out.once('drain', () => r(undefined)));
        onProgress?.({ model: k, got, total: m.archiveSize });
      }
    } finally { await new Promise((r) => out.end(() => r(undefined))); }
    if (got !== m.archiveSize || hash.digest('hex') !== m.archiveSha256) { fs.rmSync(part, { force: true }); throw new Error('checksum'); }
    if (m.member) {
      fs.renameSync(part, raw);
      try { await extract(raw, m.member, fileOf(k)); } finally { fs.rmSync(raw, { force: true }); }
    } else fs.renameSync(part, fileOf(k));
    if (!have(k)) { fs.rmSync(fileOf(k), { force: true }); throw new Error('model-size'); }
  }

  /** Downloads whatever is missing (size and sha256 checked); concurrent callers share one run. */
  function download(onProgress) {
    if (present()) return Promise.resolve();
    if (!downloading) downloading = (async () => { for (const k of Object.keys(MODELS)) await fetchOne(k, onProgress); })().finally(() => { downloading = null; });
    return downloading;
  }

  const worker = deps.worker || ((wav, opts) => new Promise((resolve, reject) => {
    const forkFn = deps.fork || childProcess.fork;
    const child = forkFn(__filename, ['--worker'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json' });
    LIVE_WORKERS.add(child);
    let result = null; let errText = ''; let timedOut = false; let settled = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* already gone */ } }, workerTimeoutMs(wav, deps.timeoutMs));
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); LIVE_WORKERS.delete(child); fn(v); };
    child.stderr?.on('data', (d) => { errText = (errText + d).slice(-500); });
    child.on('message', (m) => { result = m; });
    child.on('error', (e) => done(reject, e));
    child.on('exit', (code) => {
      if (timedOut) return done(reject, new Error('diarization worker timed out'));
      done(...(result?.ok ? [resolve, result.turns] : [reject, new Error(result?.error || errText.trim() || `worker exit ${code}`)]));
    });
    child.send({ wav, segmentation: opts.segmentation, embedding: opts.embedding, numSpeakers: opts.numSpeakers, threshold: AUTO_THRESHOLD });
  }));

  async function run(dir, opts = {}) {
    // Download first so a temp WAV decoded from the m4a does not have to survive a long model download.
    await download(opts.onProgress);
    // system.wav may already be compressed to m4a: ensureWav decodes a temp WAV when needed.
    const audio = await (deps.ensureWav || AU.ensureWav)(dir, 'system', { run: deps.audioRun });
    if (!audio) return null;
    try {
      const numSpeakers = cleanCount(opts.numSpeakers);
      const raw = await worker(audio.file, { segmentation: fileOf('segmentation'), embedding: fileOf('embedding'), numSpeakers: numSpeakers || -1 });
      return normalizeTurns(raw, { merge: !numSpeakers });
    } finally { audio.cleanup(); }
  }

  return { present, download, run, modelsDir };
}

// Worker mode: one request over IPC, one reply, exit.
if (require.main === module && process.argv[2] === '--worker') {
  process.once('message', (/** @type {any} */ req) => {
    let reply;
    try {
      const sherpa = require('sherpa-onnx-node');
      // Not sherpa.readWave: it returns an external buffer, which Electron's V8 memory cage forbids.
      const wave = require('./wav.js').readWavSamples(req.wav);
      const sd = new sherpa.OfflineSpeakerDiarization({
        segmentation: { pyannote: { model: req.segmentation }, numThreads: Math.min(4, Math.max(1, os.cpus().length - 2)) },
        embedding: { model: req.embedding, numThreads: Math.min(4, Math.max(1, os.cpus().length - 2)) },
        clustering: { numClusters: req.numSpeakers > 0 ? req.numSpeakers : -1, threshold: req.threshold },
        minDurationOn: 0.2, minDurationOff: 0.5,
      });
      reply = { ok: true, turns: sd.process(wave.samples).map((s) => ({ start: s.start, end: s.end, speaker: s.speaker })) };
    } catch (e) { reply = { ok: false, error: String(e?.message || e).slice(0, 300) }; }
    process.send?.(reply, () => process.exit(0));
  });
}

module.exports = { killWorkers, workerTimeoutMs, createDiarizer, assignSpeakers, normalizeTurns, speakersIn, cleanCount, MODELS, AUTO_THRESHOLD, MAX_SPEAKERS };
