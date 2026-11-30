'use strict';
// Files a phone attaches to a message. The wire frame is 64 KB, so a file travels as a sequence of frames:
// ctl-attach-begin {id, name, size, sha256}, ctl-attach-chunk {id, seq, data (base64)} and ctl-attach-end {id}.
// The desktop reassembles the chunks in memory, checks size and sha256, writes the file (0600, folder 0700) and
// keeps it as "ready" until a ctl-send names its id; the message then mentions the saved path as @path.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ATTACH_MAX_COUNT = 3;                 // files per phone that are uploading or waiting for their message
const ATTACH_MAX_BYTES = 10 * 1024 * 1024;  // one file
const ATTACH_CHUNK_BYTES = 32 * 1024;       // raw bytes of one chunk the phone sends (about 44 KB of base64)
const ATTACH_CHUNK_B64 = 48 * 1024;         // the most base64 characters a chunk may carry
const ATTACH_TIMEOUT_MS = 2 * 60 * 1000;    // an upload that is not finished by then is dropped
const ATTACH_READY_MS = 10 * 60 * 1000;     // a finished file nobody mentioned is forgotten (the file stays until the 7-day cleanup)
const ATTACH_KEEP_MS = 7 * 864e5;

/** A file name safe to put in a path and a prompt: no folders, no control characters or spaces, a short stem. */
function safeName(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/')).replace(/[^\w.-]+/g, '_').replace(/^\.+/, '');
  const ext = path.extname(base).slice(0, 8);
  const stem = base.slice(0, base.length - path.extname(base).length).slice(0, 40) || 'file';
  return stem + ext;
}

/** The uploads of every paired phone, keyed by the phone's public key: begin / chunk / end return 'ok' or an ack reason. */
/** @param {{ dir?: string, now?: () => number, timeoutMs?: number, readyMs?: number, maxBytes?: number }} [opts] */
function createUploadStore({ dir, now = Date.now, timeoutMs = ATTACH_TIMEOUT_MS, readyMs = ATTACH_READY_MS, maxBytes = ATTACH_MAX_BYTES } = {}) {
  const open = new Map();    // `${owner}/${id}` → { owner, id, name, size, sha, chunks, got, next, at }
  const ready = new Map();   // `${owner}/${id}` → { owner, path, at }
  const key = (owner, id) => `${owner}/${id}`;
  // a finished file already named by a message (claimed) no longer counts: the cap is about the message being written
  const count = (owner) => [...open.values(), ...[...ready.values()].filter((u) => !u.claimed)].filter((u) => u.owner === owner).length;

  function sweep() {
    const t = now();
    for (const [k, u] of open) if (t - u.at > timeoutMs) open.delete(k);
    for (const [k, u] of ready) if (t - u.at > readyMs) ready.delete(k);
  }
  function cleanDir() {
    try { for (const f of fs.readdirSync(dir)) { try { const p = path.join(dir, f); if (Date.now() - fs.statSync(p).mtimeMs > ATTACH_KEEP_MS) fs.rmSync(p); } catch { /* gone */ } } } catch { /* no folder yet */ }
  }

  function begin(owner, { id, name, size, sha256 }) {
    sweep();
    if (open.has(key(owner, id)) || ready.has(key(owner, id))) return 'bad-attachment';
    if (typeof name !== 'string' || !name || name.length > 255) return 'bad-attachment';
    if (!Number.isInteger(size) || size <= 0) return 'bad-attachment';
    if (size > maxBytes) return 'too-large';
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) return 'bad-attachment';
    if (count(owner) >= ATTACH_MAX_COUNT) return 'open-cap';
    open.set(key(owner, id), { owner, id, name: safeName(name), size, sha: sha256.toLowerCase(), chunks: [], got: 0, next: 0, at: now() });
    return 'ok';
  }

  function chunk(owner, { id, seq, data }) {
    sweep();
    const u = open.get(key(owner, id));
    if (!u) return 'stale';
    const fail = (why) => { open.delete(key(owner, id)); return why; };
    if (seq !== u.next || typeof data !== 'string' || data.length > ATTACH_CHUNK_B64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return fail('bad-attachment');
    const buf = Buffer.from(data, 'base64');
    if (u.got + buf.length > u.size) return fail('too-large');
    u.chunks.push(buf); u.got += buf.length; u.next += 1;
    return 'ok';
  }

  function end(owner, { id }) {
    sweep();
    const u = open.get(key(owner, id));
    if (!u) return 'stale';
    open.delete(key(owner, id));
    const buf = Buffer.concat(u.chunks);
    if (buf.length !== u.size || crypto.createHash('sha256').update(buf).digest('hex') !== u.sha) return 'bad-attachment';
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      cleanDir();
      const p = path.join(dir, `${crypto.randomBytes(4).toString('hex')}-${u.name}`);
      fs.writeFileSync(p, buf, { mode: 0o600, flag: 'wx' });
      ready.set(key(owner, id), { owner, path: p, at: now() });
      return 'ok';
    } catch (e) { console.error('phone attachments:', e.message); return 'failed'; }
  }

  /** The saved paths of finished uploads a message names → paths | null when one is unknown, not finished or twice named.
   *  The files are only claimed (they stop counting toward the cap); settle() removes them once the message was delivered. */
  function take(owner, ids) {
    sweep();
    if (!Array.isArray(ids) || !ids.length || ids.length > ATTACH_MAX_COUNT || new Set(ids).size !== ids.length) return null;
    const items = ids.map((id) => ready.get(key(owner, id)));
    if (items.some((i) => !i)) return null;
    items.forEach((i) => { i.claimed = true; });
    return items.map((i) => i.path);
  }

  /** The message that named these ids was delivered (used = true: forget them) or refused / dropped (they can be used again). */
  function settle(owner, ids, used) {
    for (const id of ids || []) {
      const k = key(owner, id);
      if (used) ready.delete(k); else { const i = ready.get(k); if (i) { i.claimed = false; i.at = now(); } }
    }
  }

  /** The phone removed a chip: forget the upload, open or finished, unless a message already claimed it. */
  function cancel(owner, id) {
    const k = key(owner, id);
    open.delete(k);
    if (!ready.get(k)?.claimed) ready.delete(k);
    return 'ok';
  }

  /** A phone that disconnects or forgets its uploads. */
  function drop(owner) { for (const m of [open, ready]) for (const [k, u] of m) if (u.owner === owner) m.delete(k); }

  return { begin, chunk, end, take, settle, cancel, drop, sweep, size: () => open.size + ready.size };
}

module.exports = { ATTACH_MAX_COUNT, ATTACH_MAX_BYTES, ATTACH_CHUNK_BYTES, ATTACH_CHUNK_B64, ATTACH_TIMEOUT_MS, safeName, createUploadStore };
