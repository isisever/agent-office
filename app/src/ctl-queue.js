'use strict';
// A phone's message that cannot be typed right now (the session is mid-turn, an approval prompt or a draft is open, a
// handoff lock is on, HQ is busy) waits here and is delivered, in order, as soon as the session takes input. It is
// never dropped silently: a message leaves the queue only when it was delivered, hit a hard refusal (onDrop is told)
// or outlived ttlMs (onDrop is told). The waiting messages are also kept in a JSON file (see the pure helpers below) so
// an app restart does not lose them; a message older than PERSIST_MAX_AGE_MS is dropped on load.

const PERSIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PERSIST_MAX_TEXT = 20000;

/** Pure: the waiting messages as the JSON text written to disk ({ v: 1, items: [{ key, text, at }] }). */
function serializeQueue(entries) {
  const items = (entries || []).filter((e) => e && typeof e.key === 'string' && typeof e.text === 'string' && Number.isFinite(e.at))
    .map((e) => ({ key: e.key, text: e.text, at: e.at, ...(e.fresh === true ? { fresh: true } : {}), ...(e.voice === true ? { voice: true } : {}) }));
  return JSON.stringify({ v: 1, items });
}
/** Pure: drop malformed entries and those older than maxAgeMs (or dated in the future by more than a minute). */
function pruneQueue(entries, now, maxAgeMs = PERSIST_MAX_AGE_MS) {
  return (entries || []).filter((e) => e && typeof e.key === 'string' && e.key && typeof e.text === 'string' && e.text.trim()
    && e.text.length <= PERSIST_MAX_TEXT && Number.isFinite(e.at) && now - e.at <= maxAgeMs && e.at - now <= 60000)
    .map((e) => ({ key: e.key, text: e.text, at: e.at, ...(e.fresh === true ? { fresh: true } : {}), ...(e.voice === true ? { voice: true } : {}) }));
}
/** Pure: the text of a queue file → the entries still worth delivering. A damaged or unknown file gives []. */
function loadQueue(raw, now, maxAgeMs = PERSIST_MAX_AGE_MS) {
  let j;
  try { j = JSON.parse(String(raw)); } catch { return []; }
  if (!j || j.v !== 1 || !Array.isArray(j.items)) return [];
  return pruneQueue(j.items, now, maxAgeMs);
}

/**
 * @param {{ attempt: (key: string, text: string, meta?: any) => 'ok' | 'wait' | string, onDrop?: (key: string, text: string, reason: string, meta?: any) => void,
 *           precheck?: (key: string, text: string) => string | null | undefined, onDeliver?: (key: string, text: string, meta?: any) => void, onChange?: () => void,
 *           now?: () => number, ttlMs?: number, max?: number }} o
 *   precheck returns a hard refusal reason (e.g. HQ is off) or nothing; it runs before a message is queued behind others.
 *   onDeliver(key, text, meta) runs after a message that had to wait was delivered; onChange() after the waiting set changed (to persist it).
 *   meta is an opaque value stored with the message and handed back to attempt and onDrop (the phone link that sent it).
 *   attempt returns 'ok' (delivered), 'wait' (not now, keep it) or a refusal reason (a hard failure).
 */
function createCtlQueue({ attempt, onDrop = () => {}, onDeliver = () => {}, onChange = () => {}, precheck = () => null, now = Date.now, ttlMs = 30 * 60 * 1000, max = 20 }) {
  const queues = new Map();   // key -> [{ text, at }]
  const pending = (key) => queues.get(key)?.length || 0;
  /** Deliver now when nothing is ahead of it, else (or when the session is not ready) queue it. 'ok' = delivered, 'queued' = waiting. */
  function submit(key, text, meta) {
    if (!pending(key)) {
      const r = attempt(key, text, meta);
      if (r !== 'wait') return r;
    } else {
      const hard = precheck(key, text);   // a hard refusal is answered at once, not queued behind others and dropped later
      if (hard) return hard;
    }
    const q = queues.get(key) || [];
    if (q.length >= max) return 'busy';   // an explicit refusal the phone sees, never a silent drop
    q.push({ text, at: now(), meta });
    queues.set(key, q);
    onChange();
    return 'queued';
  }
  /** Try the waiting messages of every key (call it on a timer or on a state change); returns how many were delivered. */
  function drain() {
    let done = 0;
    let changed = false;
    for (const [key, q] of [...queues]) {
      while (q.length) {
        const m = q[0];
        if (now() - m.at > ttlMs) { q.shift(); changed = true; onDrop(key, m.text, 'expired', m.meta); continue; }
        const r = attempt(key, m.text, m.meta);
        if (r === 'wait') break;
        q.shift(); changed = true;
        if (r === 'ok') { done++; onDeliver(key, m.text, m.meta); } else onDrop(key, m.text, r, m.meta);
      }
      if (!q.length) queues.delete(key);
    }
    if (changed) onChange();
    return done;
  }
  /** The waiting messages, oldest first per key, for persisting. */
  function snapshot() {
    const out = [];
    for (const [key, q] of queues) for (const m of q) out.push({ key, text: m.text, at: m.at, ...(m.meta?.fresh === true ? { fresh: true } : {}), ...(m.meta?.voice === true ? { voice: true } : {}) });
    return out;
  }
  /** Put messages loaded from disk back (meta keeps `fresh` and `voice`; voiceSay is gone with the phone link, so a restored voice turn is marked without a sink). */
  function restore(entries) {
    for (const e of entries || []) {
      const q = queues.get(e.key) || [];
      if (q.length < max) { q.push(e.fresh === true || e.voice === true ? { text: e.text, at: e.at, meta: { ...(e.fresh === true ? { fresh: true } : {}), ...(e.voice === true ? { voice: true } : {}) } } : { text: e.text, at: e.at }); queues.set(e.key, q); }
    }
  }
  return { submit, drain, pending, snapshot, restore, clear: (key) => { if (queues.delete(key)) onChange(); } };
}

module.exports = { createCtlQueue, serializeQueue, pruneQueue, loadQueue, PERSIST_MAX_AGE_MS };
