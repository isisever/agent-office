'use strict';
// Meetings: storage under <userData>/meetings/<id>/ (spec section 2.2). Folders 0700, files 0600, meta.json written
// atomically (temp file + rename). Ids are validated strictly: dirOf() throws on anything that is not a meeting id.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const wav = require('./wav.js');

const MAC_ID = /^m-\d{8}-\d{6}-[0-9a-f]{4}$/;
const PHONE_ID = /^p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isValidId = (/** @type {unknown} */ id) => typeof id === 'string' && (MAC_ID.test(id) || PHONE_ID.test(id));
const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** A fresh Mac meeting id: m-YYYYMMDD-HHMMSS-<4 hex> (local time). */
function newMacId(now = new Date()) {
  const d = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const t = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `m-${d}-${t}-${crypto.randomBytes(2).toString('hex')}`;
}

/** @param {string} root the meetings folder (<userData>/meetings) */
function createStore(root) {
  const dirOf = (/** @type {unknown} */ id) => {
    if (!isValidId(id)) throw new Error('invalid meeting id');
    return path.join(root, /** @type {string} */ (id));
  };
  const ensureRoot = () => { fs.mkdirSync(root, { recursive: true, mode: 0o700 }); };
  const metaFile = (/** @type {string} */ id) => path.join(dirOf(id), 'meta.json');

  function writeMeta(/** @type {string} */ id, /** @type {any} */ meta) {
    const file = metaFile(id);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  /**
   * Create a meeting folder + meta.json (state 'recording').
   * @param {{ id?: string, title?: string, lang?: string, prompt?: string, source?: 'mac'|'phone', channels?: string[], device?: string, now?: number }} [o]
   */
  function create(o = {}) {
    ensureRoot();
    const now = o.now ?? Date.now();
    const source = o.source === 'phone' ? 'phone' : 'mac';
    const id = o.id ?? (source === 'phone' ? `p-${crypto.randomUUID()}` : newMacId(new Date(now)));
    const dir = dirOf(id);
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) {
      // a crash can leave a folder without meta.json: reuse it; a folder WITH a meta is a real clash
      if (/** @type {any} */ (e)?.code !== 'EEXIST' || fs.existsSync(metaFile(id))) throw e;
    }
    fs.chmodSync(dir, 0o700);
    /** @type {any} */
    const meta = {
      v: 1, id, title: String(o.title || '').slice(0, 200), createdAt: now, startedAt: now, endedAt: null, durationMs: 0, source,
      state: source === 'phone' ? 'uploading' : 'recording', lang: o.lang || 'auto', prompt: String(o.prompt || '').slice(0, 2000),
      channels: o.channels || (source === 'phone' ? ['phone'] : ['mic', 'system']),
      speakers: { me: 'Me', others: 'Others', phone: 'Speaker' }, sentItems: {},
    };
    if (o.device) meta.device = o.device;
    writeMeta(id, meta);
    return meta;
  }

  const get = (/** @type {string} */ id) => {
    try { return JSON.parse(fs.readFileSync(metaFile(id), 'utf8')); } catch (e) {
      if (/invalid meeting id/.test(String(e && /** @type {any} */ (e).message))) throw e;
      return null;
    }
  };

  /** Merge `patch` into meta.json (atomic). Returns the new meta, or null when the meeting does not exist. */
  function update(/** @type {string} */ id, /** @type {Record<string, unknown> | ((m: any) => any)} */ patch) {
    const cur = get(id);
    if (!cur) return null;
    const next = typeof patch === 'function' ? (patch(cur) || cur) : { ...cur, ...patch };
    next.id = cur.id;
    writeMeta(id, next);
    return next;
  }

  /** All meetings, newest first. Unreadable folders are skipped. */
  function list() {
    let names = [];
    try { names = fs.readdirSync(root); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!isValidId(n)) continue;
      const m = get(n);
      if (m) out.push(m);
    }
    return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  function remove(/** @type {string} */ id) {
    const dir = dirOf(id);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  /**
   * Startup recovery: meetings left in 'recording' or 'paused' (crash/quit) get their WAV headers repaired, are marked
   * stopped and queued. Returns the recovered ids.
   */
  function recoverAll() {
    const recovered = [];
    for (const m of list()) {
      if (m.state !== 'recording' && m.state !== 'paused') continue;
      const dir = dirOf(m.id);
      let durationMs = 0;
      const channels = [];
      for (const ch of ['mic', 'system']) {
        const f = path.join(dir, `${ch}.wav`);
        if (!fs.existsSync(f)) continue;
        const r = wav.repair(f);
        if (r.ok) { channels.push(ch); durationMs = Math.max(durationMs, r.durationMs); }
      }
      let endedAt = Date.now();
      try { endedAt = Math.round(fs.statSync(path.join(dir, 'mic.wav')).mtimeMs); } catch { /* no mic.wav */ }
      const empty = !channels.length || durationMs <= 0;
      update(m.id, { state: empty ? 'failed' : 'queued', ...(empty ? { error: 'no-audio' } : {}), endedAt, durationMs, channels: channels.length ? channels : m.channels });
      recovered.push(m.id);
    }
    return recovered;
  }

  return { root, create, list, get, update, remove, dirOf, recoverAll, isValidId };
}

/** @type {ReturnType<typeof createStore> | null} */
let current = null;
/** Point the module-level API at <userData>/meetings. Called once at startup (WP3 wiring). */
function configure(/** @type {string} */ userDataDir) { current = createStore(path.join(userDataDir, 'meetings')); return current; }
const cur = () => { if (!current) throw new Error('meetings store not configured'); return current; };

module.exports = {
  createStore, configure, isValidId, newMacId,
  create: (/** @type {any} */ o) => cur().create(o),
  list: () => cur().list(),
  get: (/** @type {string} */ id) => cur().get(id),
  update: (/** @type {string} */ id, /** @type {any} */ p) => cur().update(id, p),
  remove: (/** @type {string} */ id) => cur().remove(id),
  dirOf: (/** @type {string} */ id) => cur().dirOf(id),
  recoverAll: () => cur().recoverAll(),
};
