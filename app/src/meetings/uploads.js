'use strict';
// Disk-backed resumable upload of phone recordings (Meetings, link frames meet-up-*; see CONTRACT v3.216).
// Uploads are keyed by device pub + meeting id, so another paired phone can never write into someone else's meeting.
// All file work is synchronous on purpose: data frames of one connection arrive back to back and the `off === stored`
// check must not interleave with a write.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const W = require('../link-wire.js');

const LIMITS = Object.freeze({
  maxChunk: W.MEET_CHUNK_MAX,          // chunk numbers 1..999
  maxRawFrame: W.MEET_RAW_CHUNK,       // raw bytes per meet-up-data frame
  maxMeetingBytes: 200 * 1024 * 1024,  // per meeting
  maxOpenPerDevice: 3,                 // meetings in state 'uploading' per device
  maxPendingBytes: 1024 * 1024 * 1024, // all pending uploads together
  idleMs: 24 * 60 * 60 * 1000,         // a partial upload with no activity is removed
});

/**
 * @typedef {object} MeetingStore  the WP1 store subset used here
 * @property {(meta: object) => object} create   creates the meeting; `meta.id` (a `p-<uuid>`) is honoured
 * @property {(id: string) => (any | null)} get  the meta.json of a meeting, or null
 * @property {(id: string, patch: object) => object} update
 * @property {(id: string) => void} remove
 * @property {(id: string) => string} dirOf      throws on an id that does not match the strict regexes
 * @property {() => Array<{ id: string, state?: string }>} list
 */

const chunkName = (n) => `chunk-${String(n).padStart(4, '0')}.m4a`;
const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });

/** @param {{ store: MeetingStore, onDone?: (mid: string) => void, now?: () => number, limits?: Partial<typeof LIMITS> }} o */
function createUploads(o) {
  const { store } = o;
  const now = o.now || Date.now;
  const L = { ...LIMITS, ...(o.limits || {}) };
  /** @type {Map<string, { pub: string, mid: string, chunk: number, size: number, sha256: string, part: string, final: string, at: number }>} */
  const open = new Map();
  const keyOf = (pub, mid, chunk) => `${pub}|${mid}|${chunk}`;

  const phoneDir = (mid) => path.join(store.dirOf(mid), 'phone');
  const sizeOf = (p) => { try { return fs.statSync(p).size; } catch { return -1; } };
  const dirBytes = (dir) => { let n = 0; try { for (const f of fs.readdirSync(dir)) n += Math.max(0, sizeOf(path.join(dir, f))); } catch { /* none yet */ } return n; };
  const safeGet = (mid) => { try { return store.get(mid); } catch { return null; } };
  const uploadingIds = () => store.list().filter((r) => r && r.state === 'uploading').map((r) => r.id);

  function begin(pub, m) {
    if (!pub || !W.isMeetPhoneId(m.mid) || !(m.chunk >= 1 && m.chunk <= L.maxChunk) || !(m.size >= 1) || !/^[0-9a-f]{64}$/.test(m.sha256) || m.ext !== 'm4a') return fail('bad-request');
    let meta = safeGet(m.mid);
    if (meta && meta.device !== pub) return fail('forbidden');
    if (meta && meta.state !== 'uploading') return fail('forbidden');   // already handed to transcription
    const dir = meta ? phoneDir(m.mid) : null;
    const final = dir ? path.join(dir, chunkName(m.chunk)) : '';
    const part = `${final}.part`;
    // bytes of the OTHER chunks of this meeting plus this chunk must stay within the meeting cap
    const others = dir ? Math.max(0, dirBytes(dir) - Math.max(0, sizeOf(final)) - Math.max(0, sizeOf(part))) : 0;
    if (others + m.size > L.maxMeetingBytes) return fail('too-large');
    if (!meta) {
      const mine = uploadingIds().filter((id) => safeGet(id)?.device === pub);
      if (mine.length >= L.maxOpenPerDevice) return fail('limit');
    }
    let pending = 0;
    for (const id of uploadingIds()) pending += dirBytes(phoneDir(id));
    const have0 = dir ? Math.max(0, sizeOf(final), sizeOf(part)) : 0;
    if (pending - have0 + m.size > L.maxPendingBytes) return fail('limit');
    if (!meta) {
      meta = store.create({ id: m.mid, title: m.title, now: m.createdAt, source: 'phone', state: 'uploading', channels: ['phone'], device: pub, lang: 'auto', prompt: '' });
    }
    const pdir = phoneDir(m.mid);
    fs.mkdirSync(pdir, { recursive: true, mode: 0o700 });
    const fin = path.join(pdir, chunkName(m.chunk));
    const prt = `${fin}.part`;
    let have = 0;
    if (sizeOf(fin) === m.size) have = m.size;                 // already complete: the phone may send meet-up-end
    else {
      fs.rmSync(fin, { force: true });
      have = Math.max(0, sizeOf(prt));
      if (have > m.size) { fs.rmSync(prt, { force: true }); have = 0; }
    }
    open.set(keyOf(pub, m.mid, m.chunk), { pub, mid: m.mid, chunk: m.chunk, size: m.size, sha256: m.sha256, part: prt, final: fin, at: now() });
    return { ok: true, have };
  }

  function data(pub, m) {
    const up = open.get(keyOf(pub, m.mid, m.chunk));
    if (!up) return fail('missing');
    const buf = Buffer.from(String(m.data), 'base64');
    if (buf.length < 1 || buf.length > L.maxRawFrame) return fail('bad-request');
    const stored = Math.max(0, sizeOf(up.part));
    if (m.off !== stored) return fail('offset', { have: stored });          // sequential only: no sparse writes, no overlap
    if (stored + buf.length > up.size) return fail('too-large');
    fs.writeFileSync(up.part, buf, { flag: 'a', mode: 0o600 });
    up.at = now();
    return { ok: true };
  }

  function end(pub, m) {
    const up = open.get(keyOf(pub, m.mid, m.chunk));
    if (!up) return fail('missing');
    const file = fs.existsSync(up.part) ? up.part : up.final;
    let okSum = false;
    try {
      const body = fs.readFileSync(file);
      okSum = body.length === up.size && crypto.createHash('sha256').update(body).digest('hex') === up.sha256;
    } catch { okSum = false; }
    if (!okSum) { fs.rmSync(up.part, { force: true }); fs.rmSync(up.final, { force: true }); open.delete(keyOf(pub, m.mid, m.chunk)); return fail('checksum'); }
    if (file === up.part) fs.renameSync(up.part, up.final);
    try { fs.chmodSync(up.final, 0o600); } catch { /* best effort */ }
    open.delete(keyOf(pub, m.mid, m.chunk));
    return { ok: true, have: up.size };
  }

  function done(pub, m) {
    const meta = safeGet(m.mid);
    if (!meta || meta.device !== pub) return fail('forbidden');
    if (meta.state !== 'uploading') return { ok: true };              // repeated done: already queued or further along
    const dir = phoneDir(m.mid);
    for (let n = 1; n <= m.chunks; n++) if (!(sizeOf(path.join(dir, chunkName(n))) > 0)) return fail('missing');
    // drop stray chunks above the declared count (a retried upload must not duplicate the tail)
    try {
      for (const f of fs.readdirSync(dir)) {
        const n = /^chunk-(\d+)\.m4a(\.part)?$/.exec(f);
        if (n && Number(n[1]) > m.chunks) fs.rmSync(path.join(dir, f), { force: true });
      }
    } catch { /* nothing to prune */ }
    store.update(m.mid, { chunks: m.chunks, state: 'queued', durationMs: m.durationMs, endedAt: now() });
    for (const k of [...open.keys()]) if (k.startsWith(`${pub}|${m.mid}|`)) open.delete(k);
    try { o.onDone?.(m.mid); } catch { /* the pipeline must not fail the phone's done */ }
    return { ok: true };
  }

  /** Is a chunk upload session of this meeting open right now? */
  function hasOpen(mid) {
    // a probe begin with no data and no end must not pin the meeting: count only sessions that got bytes or were active recently
    for (const [k, up] of open) if (k.includes(`|${mid}|`) && (sizeOf(up.part) > 0 || now() - up.at < 120000)) return true;
    return false;
  }

  /** Removes partial uploads that saw no activity for `idleMs`; returns the removed meeting ids. */
  function sweepIdle() {
    const removed = [];
    for (const id of uploadingIds()) {
      const dir = phoneDir(id);
      let newest = 0;
      try { for (const f of fs.readdirSync(dir)) newest = Math.max(newest, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* no files */ }
      try { newest = Math.max(newest, fs.statSync(dir).mtimeMs); } catch { newest = Math.max(newest, safeGet(id)?.createdAt || 0); }
      if (now() - newest > L.idleMs) {
        try { store.remove(id); removed.push(id); } catch { /* keep it, retry at the next sweep */ }
        for (const k of [...open.keys()]) if (k.includes(`|${id}|`)) open.delete(k);
      }
    }
    return removed;
  }

  return { begin, data, end, done, sweepIdle, hasOpen, LIMITS: L };
}

module.exports = { createUploads, LIMITS, chunkName };
