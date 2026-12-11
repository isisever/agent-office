'use strict';
// Meeting audio storage: once a meeting is `ready`, mic.wav / system.wav (16 kHz mono PCM) are re-encoded to AAC-LC m4a
// with the macOS built-in afconvert and the WAV is deleted. Anything that needs PCM again goes through ensureWav().
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fsp = require('node:fs/promises');

const AFCONVERT = '/usr/bin/afconvert';
const AFINFO = '/usr/bin/afinfo';
const COMPRESS_CHANNELS = ['mic', 'system'];
/** meeting directories being compressed right now */
/** dir -> promise of the running compression; ensureWav waits on it so a reader never gets a WAV that is about to be deleted. */
const COMPRESSING = new Map();
const isCompressing = (dir) => COMPRESSING.has(dir);

/** Default runner: low CPU priority, no shell, resolves stdout, rejects on a non-zero exit. */
function defaultRun(file, args) {
  return new Promise((resolve, reject) => {
    childProcess.execFile('/usr/bin/nice', ['-n', '10', file, ...args], { timeout: 600000, maxBuffer: 1 << 20 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

/** WAV (16 kHz mono PCM) -> AAC-LC m4a at ~32 kbps. */
const encodeArgs = (src, dst) => ['-f', 'm4af', '-d', 'aac', '-b', '32000', '-c', '1', src, dst];
/** m4a -> 16 kHz mono 16-bit little-endian WAV (what the STT slicer reads). */
const decodeArgs = (src, dst) => ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', src, dst];

const MAX_DURATION_DRIFT_S = 1;
const DECODE_PREFIX = 'aom-dec-';

/** Seconds of a canonical or extensible PCM WAV: data bytes / (rate * channels * bytes per sample); 0 when unreadable. */
function wavSeconds(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(Math.min(size, 4096));
    fs.readSync(fd, head, 0, head.length, 0);
    if (head.length < 12 || head.toString('latin1', 0, 4) !== 'RIFF') return 0;
    let off = 12, rate = 0, ch = 0, bits = 0;
    while (off + 8 <= head.length) {
      const id = head.toString('latin1', off, off + 4);
      const len = head.readUInt32LE(off + 4);
      if (id === 'fmt ' && off + 24 <= head.length) { ch = head.readUInt16LE(off + 10); rate = head.readUInt32LE(off + 12); bits = head.readUInt16LE(off + 22); }
      else if (id === 'data') { const bytes = Math.min(len, size - (off + 8)); const bps = rate * ch * (bits / 8); return bps > 0 ? bytes / bps : 0; }
      off += 8 + len + (len & 1);
    }
    return 0;
  } catch { return 0; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
}

/** Seconds from `afinfo` output ("estimated duration: 12.5 sec"); 0 when absent. */
function parseDuration(text) {
  const m = /estimated duration:\s*([0-9.]+)\s*sec/i.exec(String(text));
  return m ? Number(m[1]) || 0 : 0;
}

/**
 * Compresses one channel. Returns { ok, skipped?, reason?, before?, after? }. The WAV is deleted only after the m4a exists,
 * is non-empty and afinfo reports a non-zero duration; on any failure the WAV stays and the partial m4a is removed.
 */
async function compressChannel(dir, ch, opts = {}) {
  const run = opts.run || defaultRun;
  const wavFile = path.join(dir, `${ch}.wav`);
  const m4aFile = path.join(dir, `${ch}.m4a`);
  const tmp = `${m4aFile}.tmp.m4a`;
  let before;
  try { before = fs.statSync(wavFile).size; } catch { return { ok: true, skipped: true, reason: 'no-wav' }; }
  try {
    fs.rmSync(tmp, { force: true });
    await run(AFCONVERT, encodeArgs(wavFile, tmp));
    const after = fs.statSync(tmp).size;
    if (!(after > 0)) throw new Error('empty m4a');
    const dur = parseDuration(await run(AFINFO, [tmp]));
    if (!(dur > 0)) throw new Error('m4a has no duration');
    const wavDur = wavSeconds(wavFile);
    if (!(wavDur > 0) || Math.abs(dur - wavDur) > MAX_DURATION_DRIFT_S) throw new Error(`m4a duration ${dur}s differs from wav ${wavDur}s`);
    fs.renameSync(tmp, m4aFile);
    fs.rmSync(wavFile, { force: true });
    return { ok: true, before, after };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    return { ok: false, reason: String(e?.message || e).slice(0, 200) };
  }
}

/** Compresses mic/system of one meeting directory; `log(line)` receives one line per channel outcome. */
async function compressMeeting(dir, opts = {}) {
  const log = opts.log || (() => {});
  const out = {};
  // per-meeting lock: the pipeline's own compress step and the startup migration never work on one meeting at once
  if (COMPRESSING.has(dir)) { for (const ch of COMPRESS_CHANNELS) out[ch] = { ok: true, skipped: true, reason: 'locked' }; return out; }
  const work = (async () => {
    for (const ch of COMPRESS_CHANNELS) {
      const r = await compressChannel(dir, ch, opts);
      out[ch] = r;
      if (r.skipped) continue;
      log(r.ok ? `audio ${ch}: wav ${r.before} -> m4a ${r.after} bytes` : `audio ${ch}: compression failed, wav kept (${r.reason})`);
    }
  })();
  COMPRESSING.set(dir, work.catch(() => {}));
  try { await work; } finally { COMPRESSING.delete(dir); }
  return out;
}

/**
 * afconvert writes WAVE_FORMAT_EXTENSIBLE with a 40-byte fmt chunk and an FLLR padding chunk; sherpa-onnx readWave rejects
 * that ("Failed to read"). Rewrites the file as a plain 44-byte-header PCM WAV (same samples).
 */
async function canonicalizeWav(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const buf = Buffer.alloc(Math.min(size, 4096));
    await fh.read(buf, 0, buf.length, 0);
    if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') return; // leave anything else untouched
    let off = 12, fmt = null, dataStart = -1, dataLen = 0;
    while (off + 8 <= buf.length) {
      const id = buf.toString('latin1', off, off + 4);
      const len = buf.readUInt32LE(off + 4);
      const body = off + 8;
      if (id === 'fmt ') fmt = buf.subarray(body, body + Math.min(len, 16));
      else if (id === 'data') { dataStart = body; dataLen = Math.min(len, size - body); break; }
      off = body + len + (len & 1);
    }
    if (!fmt || fmt.length < 16 || dataStart < 0) return;
    if (dataStart === 44 && buf.readUInt16LE(20) === 1 && buf.readUInt32LE(16) === 16) return; // already canonical
    const head = Buffer.alloc(44);
    head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + dataLen, 4); head.write('WAVE', 8, 'latin1');
    head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16);
    fmt.copy(head, 20); head.writeUInt16LE(1, 20); // plain PCM tag instead of the extensible marker
    head.write('data', 36, 'latin1'); head.writeUInt32LE(dataLen, 40);
    const tmp = `${file}.canon.tmp`;
    const out = await fsp.open(tmp, 'w');
    try {
      await out.write(head, 0, 44, 0);
      const chunk = Buffer.alloc(1 << 20);
      let pos = dataStart, written = 44, left = dataLen;
      while (left > 0) {
        const { bytesRead } = await fh.read(chunk, 0, Math.min(chunk.length, left), pos);
        if (!bytesRead) break;
        await out.write(chunk, 0, bytesRead, written);
        pos += bytesRead; written += bytesRead; left -= bytesRead;
      }
    } finally { await out.close(); }
    await fsp.rename(tmp, file);
  } finally { await fh.close(); }
}

/**
 * Returns { file, cleanup } with a PCM WAV for the channel: the original `<ch>.wav` when it still exists, otherwise a temp
 * decode of `<ch>.m4a` (cleanup() deletes it). Returns null when the channel has no audio at all.
 */
async function ensureWav(dir, ch, opts = {}) {
  // a running compression may delete <ch>.wav any moment: wait for it, then use whatever it left (WAV or m4a)
  while (COMPRESSING.has(dir)) await COMPRESSING.get(dir);
  const wavFile = path.join(dir, `${ch}.wav`);
  if (fs.existsSync(wavFile)) return { file: wavFile, cleanup() {} };
  const m4aFile = path.join(dir, `${ch}.m4a`);
  if (!fs.existsSync(m4aFile)) return null;
  const run = opts.run || defaultRun;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aom-dec-'));
  const cleanup = () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ } };
  try {
    const file = path.join(tmpDir, `${ch}.wav`);
    await run(AFCONVERT, decodeArgs(m4aFile, file));
    if (!(fs.statSync(file).size > 44)) throw new Error('empty decode');
    await canonicalizeWav(file);
    return { file, cleanup };
  } catch (e) { cleanup(); throw e; }
}

/** Removes `aom-dec-*` temp decode dirs older than maxAgeMs (default 1 h) that a crash left behind. Returns the removed names. */
function sweepDecodeDirs({ tmpdir = os.tmpdir(), maxAgeMs = 3600000, now = Date.now() } = {}) {
  const removed = [];
  try {
    for (const name of fs.readdirSync(tmpdir)) {
      if (!name.startsWith(DECODE_PREFIX)) continue;
      const full = path.join(tmpdir, name);
      try {
        if (now - fs.statSync(full).mtimeMs <= maxAgeMs) continue;
        fs.rmSync(full, { recursive: true, force: true });
        removed.push(name);
      } catch { /* best effort */ }
    }
  } catch { /* unreadable tmpdir */ }
  return removed;
}

/** One-time / startup migration: compresses every `ready` meeting sequentially. Returns the ids it changed. */
async function migrateReady(store, opts = {}) {
  const changed = [];
  for (const snap of store.list()) {
    if (snap.state !== 'ready') continue;
    if (opts.shouldStop?.()) break;
    // the list is a stale snapshot: re-read the meeting and skip it unless it is still ready and the pipeline is not on it
    const m = store.get(snap.id);
    if (!m || m.state !== 'ready' || opts.isBusy?.(m.id)) continue;
    let dir;
    try { dir = store.dirOf(m.id); } catch { continue; }
    const hasWav = COMPRESS_CHANNELS.some((ch) => fs.existsSync(path.join(dir, `${ch}.wav`)));
    if (!hasWav) continue;
    const log = (line) => { try { fs.appendFileSync(path.join(dir, 'pipeline.log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 }); } catch { /* best effort */ } };
    const r = await compressMeeting(dir, { ...opts, log });
    if (Object.values(r).some((x) => x.ok && !x.skipped)) changed.push(m.id);
  }
  return changed;
}

module.exports = { sweepDecodeDirs, wavSeconds, MAX_DURATION_DRIFT_S, canonicalizeWav, AFCONVERT, AFINFO, COMPRESS_CHANNELS, encodeArgs, decodeArgs, parseDuration, compressChannel, compressMeeting, isCompressing, ensureWav, migrateReady };
