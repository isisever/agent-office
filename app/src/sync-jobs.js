'use strict';
// Machine-to-machine project transfer ("handoff") job registry. One job per project and machine pair: a second start
// while one is running returns the running job instead of transferring again. The numbers come from the wire (bytes
// of the session pack and the git bundle actually sent or received); an unknown total stays null, never a guess.

const SPEED_WINDOW_MS = 4000;   // speed is measured over roughly this long
const KEEP_FINISHED = 5;

/** @returns {number | null} seconds left, or null when the total or the speed is not known */
function etaSeconds(bytesDone, bytesTotal, bytesPerSec) {
  if (!Number.isFinite(bytesTotal) || bytesTotal == null || !(bytesPerSec > 0)) return null;
  const left = Math.max(0, bytesTotal - (bytesDone || 0));
  return Math.ceil(left / bytesPerSec);
}

/** Bytes per second over the samples ([{ at, bytes }]) inside the window ending at `now`; 0 until two samples exist. */
function speedOf(samples, now, windowMs = SPEED_WINDOW_MS) {
  const recent = samples.filter((s) => now - s.at <= windowMs);
  if (recent.length < 2) return 0;
  const a = recent[0];
  const b = recent[recent.length - 1];
  const dt = (b.at - a.at) / 1000;
  return dt > 0 ? Math.max(0, (b.bytes - a.bytes) / dt) : 0;
}

const keyOf = (pub, projectId) => `${pub}/${projectId}`;

/** @param {{ now?: () => number, onChange?: () => void }} [o] */
function createSyncJobs({ now = Date.now, onChange = () => {} } = {}) {
  /** @type {Map<string, any>} */ const jobs = new Map();
  const samples = new Map();
  let seq = 0;
  const pub = (j) => {
    const { cancel, ...rest } = j;
    return { ...rest, cancellable: typeof cancel === 'function' && j.phase !== 'applying' && !j.finishedAt };
  };
  const running = (j) => !j.finishedAt;
  return {
    /** Starts a job, or returns the one already running for the key: `{ job, existing }`. */
    start(key, { project, projectId = '', machine, direction, cancel = null, filesTotal = null, bytesTotal = null }) {
      const cur = jobs.get(key);
      if (cur && running(cur)) return { job: pub(cur), existing: true };
      const j = { id: `s${++seq}-${now().toString(36)}`, key, project, projectId, machine, direction, phase: 'preparing', filesDone: 0, filesTotal, bytesDone: 0, bytesTotal,
        currentFile: '', startedAt: now(), speed: 0, eta: null, error: '', ok: null, finishedAt: 0, cancel };
      jobs.set(key, j);
      samples.set(key, [{ at: j.startedAt, bytes: 0 }]);
      onChange();
      return { job: pub(j), existing: false };
    },
    /** Applies real progress; speed and ETA are derived here. Unknown totals stay null. */
    progress(key, p) {
      const j = jobs.get(key);
      if (!j || !running(j)) return null;
      const t = now();
      for (const f of ['phase', 'filesDone', 'filesTotal', 'bytesDone', 'bytesTotal', 'currentFile']) if (p[f] !== undefined) j[f] = p[f];
      const s = samples.get(key);
      if (p.bytesDone !== undefined) { s.push({ at: t, bytes: j.bytesDone }); while (s.length > 60) s.shift(); }
      j.speed = speedOf(s, t);
      j.eta = etaSeconds(j.bytesDone, j.bytesTotal, j.speed);
      onChange();
      return pub(j);
    },
    setCancel(key, fn) { const j = jobs.get(key); if (j) j.cancel = fn; },
    finish(key, { ok, error = '', unknown = false }) {
      const j = jobs.get(key);
      if (!j || !running(j)) return null;
      Object.assign(j, { ok: Boolean(ok), unknown: Boolean(unknown) && !ok, error: ok ? '' : String(error || 'failed'), phase: ok ? 'done' : unknown ? 'unknown' : 'failed', finishedAt: now(), speed: 0, eta: null, cancel: null });
      if (ok && j.bytesTotal != null) j.bytesDone = j.bytesTotal;
      const done = [...jobs.values()].filter((x) => !running(x));
      for (const x of done.slice(0, Math.max(0, done.length - KEEP_FINISHED))) { jobs.delete(x.key); samples.delete(x.key); }
      onChange();
      return pub(j);
    },
    /** Asks the running job to stop; false when it cannot be stopped (unknown, finished or already applying). */
    cancel(id) {
      const j = [...jobs.values()].find((x) => x.id === id);
      if (!j || !running(j) || j.phase === 'applying' || typeof j.cancel !== 'function') return false;
      try { return j.cancel() !== false; } catch { return false; }
    },
    get(key) { const j = jobs.get(key); return j ? pub(j) : null; },
    /** The running job that moves this project, whatever the machine, or null. */
    runningForProject(projectId) { const j = [...jobs.values()].find((x) => running(x) && x.projectId === projectId); return j ? pub(j) : null; },
    isRunning(key) { const j = jobs.get(key); return Boolean(j && running(j)); },
    list() { return [...jobs.values()].map(pub); },
  };
}

module.exports = { createSyncJobs, etaSeconds, speedOf, keyOf };
