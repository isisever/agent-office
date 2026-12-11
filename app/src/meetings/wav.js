'use strict';
// Meetings: 16 kHz mono PCM16 WAV writer. The header is written first with zero sizes and fixed up on finalize();
// repair() fixes a file whose writer never finalized (crash), so a recording is valid up to the last write.
const fs = require('node:fs');

const HEADER_BYTES = 44;
const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const BITS = 16;
const BYTES_PER_SECOND = SAMPLE_RATE * CHANNELS * (BITS / 8);

/** The 44-byte RIFF/WAVE header for `dataBytes` bytes of PCM16 data. */
function header(dataBytes = 0) {
  const h = Buffer.alloc(HEADER_BYTES);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(Math.min(0xffffffff, 36 + dataBytes), 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);                       // PCM
  h.writeUInt16LE(CHANNELS, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(BYTES_PER_SECOND, 28);
  h.writeUInt16LE(CHANNELS * (BITS / 8), 32);   // block align
  h.writeUInt16LE(BITS, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(Math.min(0xffffffff, dataBytes), 40);
  return h;
}

/**
 * Open a new WAV file (mode 0600) for appending PCM16 data.
 * @param {string} file
 */
function createWriter(file) {
  const fd = fs.openSync(file, 'w', 0o600);
  try { fs.fchmodSync(fd, 0o600); } catch { /* best effort */ }
  fs.writeSync(fd, header(0), 0, HEADER_BYTES, 0);
  let dataBytes = 0;
  let closed = false;
  return {
    /** Append PCM16 bytes (an odd trailing byte is dropped). */
    append(/** @type {Uint8Array} */ buf) {
      if (closed) throw new Error('wav writer closed');
      const len = buf.length - (buf.length % 2);
      if (!len) return;
      let off = 0;
      while (off < len) off += fs.writeSync(fd, buf, off, len - off, HEADER_BYTES + dataBytes + off);
      dataBytes += len;
    },
    /** Append `ms` milliseconds of silence. */
    appendSilence(/** @type {number} */ ms) {
      let left = Math.round((Math.max(0, ms) / 1000) * SAMPLE_RATE) * 2;
      const chunk = Buffer.alloc(Math.min(left, 64 * 1024));
      while (left > 0) { const n = Math.min(left, chunk.length); this.append(chunk.subarray(0, n)); left -= n; }
    },
    /** Bytes of PCM data written so far. */
    get bytes() { return dataBytes; },
    get durationMs() { return Math.round((dataBytes / BYTES_PER_SECOND) * 1000); },
    /** Write the real sizes into the header and close the file. Idempotent. */
    finalize() {
      if (closed) return;
      closed = true;
      try { fs.writeSync(fd, header(dataBytes), 0, HEADER_BYTES, 0); } finally { fs.closeSync(fd); }
    },
  };
}

/**
 * Repair a WAV whose header sizes are stale or whose last sample is cut: truncate to a whole sample and rewrite the header.
 * @param {string} file
 * @returns {{ ok: boolean, dataBytes: number, durationMs: number }}
 */
function repair(file) {
  let size;
  try { size = fs.statSync(file).size; } catch { return { ok: false, dataBytes: 0, durationMs: 0 }; }
  const fd = fs.openSync(file, 'r+');
  try {
    const dataBytes = Math.max(0, size - HEADER_BYTES) & ~1;
    if (size < HEADER_BYTES) fs.ftruncateSync(fd, 0);
    else if (size !== HEADER_BYTES + dataBytes) fs.ftruncateSync(fd, HEADER_BYTES + dataBytes);
    fs.writeSync(fd, header(dataBytes), 0, HEADER_BYTES, 0);
    fs.fchmodSync(fd, 0o600);
    return { ok: true, dataBytes, durationMs: Math.round((dataBytes / BYTES_PER_SECOND) * 1000) };
  } finally { fs.closeSync(fd); }
}

// Parse a 16-bit PCM WAV in plain JS (no native readWave: Electron's V8 memory cage rejects external buffers).
// Walks the RIFF chunks, so extensible / padded headers work. Multi-channel input is averaged to mono.
function parsePcm16(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let fmt = null; let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = { tag: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
      if (fmt.tag === 0xfffe && size >= 26) fmt.tag = buf.readUInt16LE(body + 24);
    } else if (id === 'data') {
      if (!fmt) throw new Error('data chunk before fmt chunk');
      if (fmt.tag !== 1 || fmt.bits !== 16 || fmt.channels < 1) throw new Error('unsupported WAV format (need 16-bit PCM)');
      const avail = Math.min(size, buf.length - body);
      const frames = Math.floor(avail / (2 * fmt.channels));
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < fmt.channels; c++) sum += buf.readInt16LE(body + (i * fmt.channels + c) * 2);
        samples[i] = sum / fmt.channels / 32768;
      }
      return { sampleRate: fmt.sampleRate, channels: fmt.channels, samples };
    }
    off = body + size + (size & 1);
  }
  throw new Error('no data chunk');
}

function readWavSamples(file) { return parsePcm16(require('node:fs').readFileSync(file)); }

module.exports = { parsePcm16, readWavSamples, HEADER_BYTES, SAMPLE_RATE, BYTES_PER_SECOND, header, createWriter, repair };
