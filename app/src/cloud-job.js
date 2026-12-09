// Live job state for iCloud backup and restore (src/cloud-backup.js), plus the iCloud upload-status reader.
// One job at a time: `start` returns the running job instead of creating a second one. The state is plain data so the
// renderer can show it at any time (icloud.job() IPC) and follow it through the push event.
'use strict';

const { execFile } = require('child_process');

/** @typedef {'waiting'|'packing'|'skipped-unchanged'|'backed-up'|'uploading'|'uploaded'|'downloading'|'extracting'|'restored'|'waiting-icloud'|'failed'} ItemStatus */
/** @typedef {{ id: string, name: string, status: ItemStatus, bytes: number, uploadedPct?: number, stalledMs?: number, downloadedPct?: number, error?: string, detail?: string }} JobItem */
/** @typedef {{ kind: 'backup'|'restore', startedAt: number, running: boolean, phase: 'running'|'uploading'|'finished', items: JobItem[], done: number, failed: number, waiting: number, pendingUpload: number, upload?: { total: number, uploaded: number, stalledMs: number, bytesTotal?: number, bytesUploaded?: number, etaMs?: number | null, ended?: boolean }, icloud?: boolean, total: number, bytesTotal: number, bytesDone: number, error?: string }} Job */

/** Items that really finished. A failed item is never counted as done. */
// 'backed-up' = the archive is written and checked locally: that is a finished backup, whatever iCloud does later.
const ITEM_DONE = new Set(['skipped-unchanged', 'backed-up', 'uploaded', 'restored']);
/** Items that no longer need work from this process (an uploading item is finished packing; iCloud does the rest). */
const ITEM_HANDLED = new Set(['skipped-unchanged', 'backed-up', 'uploading', 'uploaded', 'restored']);

/** Recomputes the totals of a job from its items. Mutates and returns `job`. @param {Job} job */
function recount(job) {
  job.total = job.items.length;
  job.done = job.items.filter((i) => ITEM_HANDLED.has(i.status)).length;
  job.failed = job.items.filter((i) => i.status === 'failed').length;
  job.waiting = job.items.filter((i) => i.status === 'waiting-icloud').length;   // restore: the archive has not arrived from iCloud yet
  job.pendingUpload = job.items.filter((i) => i.status === 'uploading').length;   // backup: written locally, iCloud has not finished uploading
  job.bytesTotal = job.items.reduce((n, i) => n + (i.status === 'failed' ? 0 : (i.bytes || 0)), 0);   // failed items move no bytes
  job.bytesDone = job.items.reduce((n, i) => {
    if (ITEM_DONE.has(i.status)) return n + (i.bytes || 0);
    if (i.status === 'uploading' && typeof i.uploadedPct === 'number') return n + Math.round(((i.bytes || 0) * i.uploadedPct) / 100);
    if (i.status === 'downloading' && typeof i.downloadedPct === 'number') return n + Math.round(((i.bytes || 0) * i.downloadedPct) / 100);
    if (i.status === 'extracting') return n + (i.bytes || 0);
    return n;
  }, 0);
  return job;
}

/**
 * @param {{ emit?: (job: Job | null) => void, now?: () => number }} [o]
 */
function createJobStore({ emit = () => {}, now = Date.now } = {}) {
  /** @type {Job | null} */
  let job = null;
  const snapshot = () => (job ? JSON.parse(JSON.stringify(job)) : null);
  const push = () => { if (job) { recount(job); try { emit(snapshot()); } catch {} } };
  return {
    /** The current (or last finished) job, as a copy. */
    current: snapshot,
    /** True while a job is running (not while only iCloud is still uploading). */
    busy: () => !!job && job.running,
    /**
     * Starts a job. When one is running, returns `{ started: false, job }` and changes nothing.
     * @param {'backup'|'restore'} kind @param {{ id: string, name: string, bytes?: number }[]} [items]
     */
    start(kind, items = []) {
      if (job && job.running) return { started: false, job: snapshot() };
      job = { kind, startedAt: now(), running: true, phase: 'running', items: items.map((i) => ({ id: i.id, name: i.name, status: 'waiting', bytes: i.bytes || 0 })), done: 0, failed: 0, waiting: 0, pendingUpload: 0, total: 0, bytesTotal: 0, bytesDone: 0 };
      push();
      return { started: true, job: snapshot() };
    },
    /** Adds an item that was not known at start (for example an account archive). @param {{ id: string, name: string, bytes?: number }} i */
    addItem(i) { if (job && !job.items.some((x) => x.id === i.id)) { job.items.push({ id: i.id, name: i.name, status: 'waiting', bytes: i.bytes || 0 }); push(); } },
    /** @param {string} id @param {Partial<JobItem>} patch */
    update(id, patch) {
      const it = job && job.items.find((x) => x.id === id);
      if (!it) return;
      Object.assign(it, patch);
      if (patch.status && patch.status !== 'failed' && !('error' in patch)) delete it.error;
      push();
    },
    /** The run itself is over; `phase` says whether uploads are still pending. @param {{ error?: string, uploading?: boolean }} [o] */
    finish({ error, uploading = false } = {}) {
      if (!job || !job.running) return;
      job.running = false;
      job.phase = uploading ? 'uploading' : 'finished';
      if (error) job.error = error;
      push();
    },
    /** Sets the iCloud upload counts (files, not bytes) of the finished backup. @param {{ total: number, uploaded: number, stalledMs: number, bytesTotal?: number, bytesUploaded?: number, etaMs?: number | null } | null} u */
    setUpload(u) { if (job) { if (u) job.upload = u; else delete job.upload; push(); } },
    /** Records whether the backup location is inside iCloud Drive (the UI words advice differently otherwise). @param {{ icloud: boolean }} l */
    setLocation(l) { if (job) { job.icloud = l.icloud === true; push(); } },
    /** Marks the upload counts as no longer followed (the watch gave up); the counts stay as the last known state. */
    endUpload() { if (job && job.upload && job.upload.uploaded < job.upload.total) { job.upload = { ...job.upload, stalledMs: 0, ended: true }; push(); } else if (job && job.upload) { delete job.upload; push(); } },
    /** Ends the upload watch. */
    settle() { if (job && job.phase === 'uploading') { job.phase = 'finished'; push(); } },
    /** True when this is still the job that started at `startedAt` (a watcher must stop when a newer job began). @param {number} startedAt */
    isCurrent: (startedAt) => !!job && job.startedAt === startedAt,
  };
}

/** One-line JXA program: reads the iCloud upload keys of a list of files (paths are embedded as JSON). */
function uploadScript(paths) {
  return `ObjC.import('Foundation');
const keys = $(['NSURLIsUbiquitousItemKey','NSURLUbiquitousItemIsUploadedKey','NSURLUbiquitousItemIsUploadingKey','NSURLUbiquitousItemUploadingErrorKey']);
const out = ${JSON.stringify(paths)}.map((p) => {
  const d = $.NSURL.fileURLWithPath(p).resourceValuesForKeysError(keys, null);
  if (!d || !d.js) return { path: p, error: 'unreadable' };
  const g = (k) => { const v = d.objectForKey($(k)); return v && !v.isNil() ? (typeof v.js === 'object' ? ObjC.unwrap(v.localizedDescription) : v.js) : null; };
  return { path: p, ubiq: g('NSURLIsUbiquitousItemKey'), uploaded: g('NSURLUbiquitousItemIsUploadedKey'), uploading: g('NSURLUbiquitousItemIsUploadingKey'), error: g('NSURLUbiquitousItemUploadingErrorKey') };
});
JSON.stringify(out);`;
}

/**
 * Parses the JSON that the upload script prints into a state per path. The URL resource keys give booleans only (no
 * percentage), so the state is one of: uploaded, uploading, waiting (iCloud has not started), error, unknown (not an iCloud file).
 * @param {string} stdout @returns {Map<string, { state: 'uploaded'|'uploading'|'waiting'|'error'|'unknown', error?: string }>}
 */
function parseUploadStatus(stdout) {
  const map = new Map();
  let list = [];
  try { list = JSON.parse(String(stdout).trim()); } catch { return map; }
  if (!Array.isArray(list)) return map;
  for (const r of list) {
    if (!r || typeof r.path !== 'string') continue;
    if (r.error === 'unreadable' || r.ubiq !== true) { map.set(r.path, { state: 'unknown' }); continue; }
    if (r.uploaded === true) map.set(r.path, { state: 'uploaded' });
    else if (r.uploading === true) map.set(r.path, { state: 'uploading', ...(typeof r.error === 'string' && r.error ? { error: r.error } : {}) });
    else if (typeof r.error === 'string' && r.error) map.set(r.path, { state: 'error', error: r.error });
    else map.set(r.path, { state: 'waiting' });
  }
  return map;
}

/** Reads the upload state of files through osascript (macOS). Resolves to an empty map when that is not possible. @param {string[]} paths */
function readUploadStatus(paths, { exec = null } = {}) {
  if (!paths.length || (process.platform !== 'darwin' && !exec)) return Promise.resolve(new Map());
  const run = exec || ((cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (e, stdout) => (e ? reject(e) : resolve({ stdout })))));
  return Promise.resolve(run('osascript', ['-l', 'JavaScript', '-e', uploadScript(paths)])).then((r) => parseUploadStatus(typeof r === 'string' ? r : r.stdout), () => new Map());
}

/**
 * Follows the iCloud upload of the archives a backup wrote. `files` maps an item id to its archive paths (with sizes).
 * Reports per-file upload counts on the job (`job.upload`), marks an item uploaded once all its archives are, and stops when
 * all are uploaded, the job was replaced, or `maxMs` passed. Returns a stop function.
 * @param {ReturnType<typeof createJobStore>} store @param {number} startedAt @param {Map<string, { path: string, size: number }[]>} files
 * @param {{ intervalMs?: number, maxMs?: number, read?: (paths: string[]) => Promise<Map<string, any>>, onDone?: () => void, onTick?: (st: Map<string, any>, files: Map<string, any>, sum: { total: number, uploaded: number }) => void }} [o]
 */
function watchUploads(store, startedAt, files, { intervalMs = 5000, maxMs = 6 * 3600 * 1000, read = readUploadStatus, onDone = () => {}, onTick = () => {} } = {}) {
  let stopped = false;
  let timer = null;
  const t0 = Date.now();
  let lastSig = '';
  let lastChange = Date.now();   // the last time any file changed upload state (iCloud reports booleans only, so "nothing changed" is the stall signal)
  const stop = () => { stopped = true; if (timer) clearTimeout(timer); };
  const tick = async () => {
    if (stopped || !store.isCurrent(startedAt)) return;
    const all = [...files.values()].flat().map((f) => f.path);
    const st = await read(all);
    if (stopped || !store.isCurrent(startedAt)) return;
    if (st.size) {
      const sum = uploadCounts(st, all);
      const sig = all.map((p) => (st.get(p) || {}).state || '?').join(',');
      if (sig !== lastSig) { lastSig = sig; lastChange = Date.now(); }
      const bytes = uploadBytes(st, files);
      store.setUpload({ total: sum.total, uploaded: sum.uploaded, stalledMs: sum.uploaded < sum.total ? Date.now() - lastChange : 0, bytesTotal: bytes.total, bytesUploaded: bytes.uploaded, etaMs: uploadEta(bytes, Date.now() - t0) });
      try { onTick(st, files, sum); } catch {}   // e.g. the sidecar writer; never breaks the watch
      // an item whose every archive is uploaded becomes "uploaded"; a slow upload never changes an item into a problem
      for (const [id, list] of files) if (list.every((f) => (st.get(f.path) || {}).state === 'uploaded')) store.update(id, { status: 'uploaded', uploadedPct: 100 });
      if (sum.uploaded >= sum.total) { store.settle(); onDone(); return; }
    }
    if (!st.size || Date.now() - t0 > maxMs) { store.endUpload(); store.settle(); onDone(); return; }   // gave up (unreadable or too long): the last counts are no longer live
    timer = setTimeout(tick, intervalMs);
    timer.unref?.();
  };
  timer = setTimeout(tick, 0);
  return stop;
}

/**
 * File counts of an upload status map: `total` counts files iCloud tracks (unknown ones, not in iCloud, are left out), `uploaded` those done.
 * @param {Map<string, { state: string }>} st @param {string[]} paths @returns {{ total: number, uploaded: number }}
 */
function uploadCounts(st, paths) {
  let total = 0, uploaded = 0;
  for (const p of paths) { const s = st.get(p); if (!s || s.state === 'unknown') continue; total++; if (s.state === 'uploaded') uploaded++; }
  return { total, uploaded };
}

/**
 * Bytes of the tracked archives and how many are already uploaded (whole files only: iCloud reports booleans, no partial progress).
 * @param {Map<string, { state: string }>} st @param {Map<string, { path: string, size: number }[]>} files @returns {{ total: number, uploaded: number }}
 */
function uploadBytes(st, files) {
  let total = 0, uploaded = 0;
  for (const list of files.values()) for (const f of list) { const s = st.get(f.path); if (!s || s.state === 'unknown') continue; total += f.size || 0; if (s.state === 'uploaded') uploaded += f.size || 0; }
  return { total, uploaded };
}

/** Estimated remaining ms from the average rate so far; null while there is no basis (nothing uploaded yet or under 10 s observed). */
function uploadEta(bytes, elapsedMs) {
  if (!bytes || bytes.uploaded <= 0 || elapsedMs < 10000 || bytes.uploaded >= bytes.total) return null;
  return Math.round(((bytes.total - bytes.uploaded) * elapsedMs) / bytes.uploaded);
}

module.exports = { uploadBytes, uploadEta, createJobStore, parseUploadStatus, readUploadStatus, uploadScript, watchUploads, uploadCounts, recount, ITEM_DONE };
