// What a project handoff job (src/sync-jobs.js) is doing right now, for the chip and its popover (labels: locale keys
// `sync.phase.<phase>` and `sync.short.<phase>`). Pure.

/** 95 → "1:35"; 3700 → "1:01:40". @param {number} s */
function clock(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Whole megabytes, one decimal below 10. @param {number} bytes */
function mb(bytes) {
  const v = Math.max(0, bytes) / (1024 * 1024);
  return v < 10 ? v.toFixed(1) : String(Math.floor(v));
}

/**
 * @param {any} j a job from `sync:jobs`; `phase` is preparing | asking | sending | applying | done | failed | unknown
 * @param {number} now
 * @returns {{ phase: string, vars: Record<string, any>, elapsed: string, accept: boolean }}
 */
export function phaseOf(j, now) {
  const total = j.bytesTotal > 0 ? j.bytesTotal : 0;
  const vars = {
    machine: j.machine,
    pct: total ? Math.min(100, Math.floor((j.bytesDone / total) * 100)) : 0,
    done: mb(j.bytesDone || 0),
    total: total ? mb(total) : '?',
    reason: j.error || '',
  };
  let phase = 'preparing';
  if (j.finishedAt) phase = j.ok ? 'done' : j.unknown ? 'unknown' : 'failed';
  else if (j.phase === 'asking' || j.phase === 'applying') phase = j.phase;
  // the session pack goes first, then the git bundle (`currentFile` names the part on the wire)
  else if (j.phase === 'sending') phase = j.currentFile === 'bundle' ? 'code' : 'sessions';
  const elapsed = clock(Math.max(0, Math.floor(((j.finishedAt || now) - (j.startedAt || now)) / 1000)));
  return { phase, vars, elapsed, accept: phase === 'asking' };   // accept: show the "accept it over there" hint
}
