// Project handoff v2 (cap 'ho2'): bounded-memory file transfer and the compressed session pack. No Electron, no network.
// Sender: fileSource() describes a file (size + sha-256, hashed in a stream) and readChunks() yields it in link-sized
// pieces. Receiver: ChunkSink writes the pieces to a file as they arrive, hashing as it goes. The session pack is a gzip
// stream of records [u32 header length][JSON header][raw bytes], so no file is ever held as one base64 string.
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const stream = require('stream');
const { Readable } = stream;

/** Streams a file through sha-256. Resolves the hex digest. */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (b) => h.update(b)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}
/** @returns {Promise<{ file: string, size: number, sha: string }>} */
async function fileSource(file) { return { file, size: fs.statSync(file).size, sha: await sha256File(file) }; }

/** Yields { seq, data: Buffer } pieces of a file, `chunk` bytes each (the last one shorter), starting at piece `fromSeq`. */
async function* readChunks(file, chunk, fromSeq = 0) {
  const fd = await fs.promises.open(file, 'r');
  try {
    const size = (await fd.stat()).size;
    const buf = Buffer.allocUnsafe(chunk);
    for (let off = fromSeq * chunk, seq = fromSeq; off < size; off += chunk, seq++) {
      const { bytesRead } = await fd.read(buf, 0, Math.min(chunk, size - off), off);
      if (bytesRead <= 0) throw new Error('short-read');
      yield { seq, data: Buffer.from(buf.subarray(0, bytesRead)) };
    }
  } finally { await fd.close(); }
}

/** Receives the pieces of one part into a file; checks size and sha-256 at the end. */
class ChunkSink {
  constructor(file, size, sha) {
    this.file = file; this.size = size; this.sha = sha; this.bytes = 0; this.seq = 0;
    this.hash = crypto.createHash('sha256');
    this.fd = fs.openSync(file, 'w', 0o600);
  }
  /** @returns {'ok' | 'bad-seq' | 'too-large'} (a write error such as a full disk throws) */
  write(seq, buf) {
    if (seq !== this.seq) return 'bad-seq';
    if (this.bytes + buf.length > this.size) return 'too-large';
    fs.writeSync(this.fd, buf);
    this.hash.update(buf);
    this.bytes += buf.length; this.seq++;
    return 'ok';
  }
  get complete() { return this.bytes === this.size; }
  /** Closes the file; true when the content matches the announced sha-256. */
  finish() {
    this.close();
    return this.complete && this.hash.digest('hex') === this.sha;
  }
  close() { if (this.fd != null) { try { fs.closeSync(this.fd); } catch { /* closed */ } this.fd = null; } }
  discard() { this.close(); fs.rmSync(this.file, { force: true }); }
}

// --- the session pack (v2)

/**
 * Writes records to a gzip file. Each entry is { header, file? }: the file's bytes (header.size of them) follow the header.
 * @param {string} outFile @param {{ header: any, file?: string }[]} entries
 */
async function writeRecords(outFile, entries) {
  async function* gen() {
    for (const e of entries) {
      const head = Buffer.from(JSON.stringify(e.header));
      const len = Buffer.alloc(4); len.writeUInt32BE(head.length);
      yield Buffer.concat([len, head]);
      if (e.file) yield* fs.createReadStream(e.file);
    }
  }
  await pipeline(Readable.from(gen()), zlib.createGzip({ level: 6 }), fs.createWriteStream(outFile, { mode: 0o600 }));
}

/**
 * A write stream that cannot hang: an 'error' (disk full, ...) rejects the pending write()/end() instead of being
 * thrown uncaught. abort() destroys the stream and, unless `keep`, removes the partial file.
 * `opts.stream` lets a test inject the stream.
 */
class FileOut {
  constructor(dest, { flags = 'w', mode = 0o600, stream = null } = {}) {
    this.dest = dest;
    this.err = null;
    this.waiters = [];
    this.s = stream || fs.createWriteStream(dest, { flags, mode });
    this.s.on('error', (e) => { this.err = e; this._wake(); });
  }
  _wake() { const w = this.waiters; this.waiters = []; for (const f of w) f(); }
  _wait(ev) {
    return new Promise((resolve, reject) => {
      const done = () => { this.s.removeListener(ev, done); if (this.err) reject(this.err); else resolve(); };
      this.s.once(ev, done);
      this.waiters.push(done);
    });
  }
  async write(b) {
    if (this.err) throw this.err;
    if (!this.s.write(b)) await this._wait('drain');
    if (this.err) throw this.err;
  }
  async end() {
    if (this.err) throw this.err;
    const finished = this._wait('finish');
    this.s.end();
    await finished;
  }
  abort(keep = false) {
    try { this.s.destroy(); } catch { /* already closed */ }
    if (!keep) fs.rmSync(this.dest, { force: true });
  }
}

/**
 * Reads a gzip record file. `onRecord(header, readBody)` is called per record and must await readBody(destFile?) to
 * consume the body: to a file, or into a Buffer (at most maxMem bytes) when no file is given. An unread body is skipped.
 */
async function readRecords(inFile, onRecord, { maxMem = 64 * 1024 * 1024 } = {}) {
  // pipeline forwards a read error to the gunzip stream, so the iteration below rejects instead of hanging
  const gunzip = zlib.createGunzip();
  stream.pipeline(fs.createReadStream(inFile), gunzip, () => {});
  const it = gunzip[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  let ended = false;
  const need = async (n) => {   // at least n bytes in `pending`; false at the end of the stream
    while (pending.length < n && !ended) { const { value, done } = await it.next(); if (done) ended = true; else pending = pending.length ? Buffer.concat([pending, value]) : value; }
    return pending.length >= n;
  };
  const take = (n) => { const b = pending.subarray(0, n); pending = pending.subarray(n); return b; };
  for (;;) {
    if (!(await need(4))) { if (pending.length) throw new Error('truncated'); return; }
    const hl = take(4).readUInt32BE();
    if (hl > 1024 * 1024 || !(await need(hl))) throw new Error('truncated');
    const header = JSON.parse(take(hl).toString('utf8'));
    let left = Number.isInteger(header.size) && header.size >= 0 ? header.size : 0;
    let consumed = false;
    const readBody = async (dest) => {
      consumed = true;
      if (!dest && left > maxMem) throw new Error('record-too-large');
      const parts = [];
      const out = dest ? new FileOut(dest) : null;
      try {
        while (left > 0) {
          if (!(await need(1))) throw new Error('truncated');
          const b = take(Math.min(left, pending.length)); left -= b.length;
          if (!out) parts.push(Buffer.from(b)); else await out.write(b);
        }
        if (out) await out.end();
      } catch (e) { if (out) out.abort(); throw e; }
      return out ? null : Buffer.concat(parts);
    };
    await onRecord(header, readBody);
    if (!consumed) await readBody(null).catch(async () => { while (left > 0) { if (!(await need(1))) throw new Error('truncated'); left -= take(Math.min(left, pending.length)).length; } });
    if (left > 0) throw new Error('truncated');
  }
}

module.exports = { sha256File, fileSource, readChunks, ChunkSink, writeRecords, readRecords, FileOut };
