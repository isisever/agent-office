'use strict';
// Meeting audio storage: once a meeting is `ready`, mic.wav / system.wav (16 kHz mono PCM) are re-encoded to AAC-LC m4a
// with the macOS built-in afconvert and the WAV is deleted. Anything that needs PCM again goes through ensureWav().
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const AFCONVERT = '/usr/bin/afconvert';
const AFINFO = '/usr/bin/afinfo';
const COMPRESS_CHANNELS = ['mic', 'system'];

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
  for (const ch of COMPRESS_CHANNELS) {
    const r = await compressChannel(dir, ch, opts);
    out[ch] = r;
    if (r.skipped) continue;
    log(r.ok ? `audio ${ch}: wav ${r.before} -> m4a ${r.after} bytes` : `audio ${ch}: compression failed, wav kept (${r.reason})`);
  }
  return out;
}

/**
 * afconvert writes WAVE_FORMAT_EXTENSIBLE with a 40-byte fmt chunk and an FLLR padding chunk; sherpa-onnx readWave rejects
 * that ("Failed to read"). Rewrites the file as a plain 44-byte-header PCM WAV (same samples).
 */
function canonicalizeWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not a WAV');
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('latin1', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') fmt = buf.subarray(body, body + Math.min(size, 16));
    else if (id === 'data') { data = buf.subarray(body, Math.min(body + size, buf.length)); break; }
    off = body + size + (size & 1);
  }
  if (!fmt || fmt.length < 16 || !data) throw new Error('WAV has no fmt/data chunk');
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'latin1');
  head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16);
  fmt.copy(head, 20); head.writeUInt16LE(1, 20); // plain PCM tag instead of the extensible marker
  head.write('data', 36, 'latin1'); head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

/**
 * Returns { file, cleanup } with a PCM WAV for the channel: the original `<ch>.wav` when it still exists, otherwise a temp
 * decode of `<ch>.m4a` (cleanup() deletes it). Returns null when the channel has no audio at all.
 */
async function ensureWav(dir, ch, opts = {}) {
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
    canonicalizeWav(file);
    return { file, cleanup };
  } catch (e) { cleanup(); throw e; }
}

/** One-time / startup migration: compresses every `ready` meeting sequentially. Returns the ids it changed. */
async function migrateReady(store, opts = {}) {
  const changed = [];
  for (const m of store.list()) {
    if (m.state !== 'ready') continue;
    if (opts.shouldStop?.()) break;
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

module.exports = { canonicalizeWav, AFCONVERT, AFINFO, COMPRESS_CHANNELS, encodeArgs, decodeArgs, parseDuration, compressChannel, compressMeeting, ensureWav, migrateReady };
