'use strict';
const { validSessionId } = require('./studio.js');
// Pinned projects (Studio sidebar): state.pinned is an array of project ids in pin order (newest last). CommonJS because
// src/projects.js (main process) uses it; the renderer-side split of the list is `pinSections` in studio-order.mjs.

/** A cleaned `pinned` list: strings only, no duplicates, order kept. */
function cleanPinned(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x) => typeof x === 'string' && x))];
}

/** Drops ids that are not (or no longer) projects the list shows; an empty list is omitted from the state. */
function prunePinned(state) {
  if (!state || !('pinned' in state)) return state;
  const known = new Set((state.projects || []).filter((p) => p && !p.staffOwner && !p.hq).map((p) => p.id));
  const next = cleanPinned(state.pinned).filter((id) => known.has(id));
  const { pinned: _old, ...rest } = state;
  return next.length ? { ...rest, pinned: next } : rest;
}

/** Pins (pin = true) or unpins a project; a new pin goes last. Returns the same state when nothing changes. */
function setPinned(state, id, pin) {
  const cur = cleanPinned(state.pinned);
  const has = cur.includes(id);
  if (pin === has) return state;
  if (pin && !(state.projects || []).some((p) => p && p.id === id && !p.staffOwner && !p.hq)) return state;
  return prunePinned({ ...state, pinned: pin ? [...cur, id] : cur.filter((x) => x !== id) });
}

/** At most this many pinned sessions are kept; pinning one more drops the oldest. */
const SESSION_PINS_MAX = 30;

/** A cleaned `sessionPins` list: { sessionId, projectId, title } entries, ids required, duplicates keep the first. */
function cleanSessionPins(raw) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(raw) ? raw : []) {
    const sessionId = typeof p?.sessionId === 'string' ? validSessionId(p.sessionId.trim()) : '';
    const projectId = typeof p?.projectId === 'string' ? p.projectId.trim() : '';
    if (!sessionId || !projectId || projectId.length > 100 || seen.has(sessionId)) continue;
    seen.add(sessionId);
    out.push({ sessionId, projectId, title: typeof p.title === 'string' ? p.title.slice(0, 200) : '' });
  }
  return out.slice(0, SESSION_PINS_MAX);
}

/** Drops session pins whose project is gone; an empty list is omitted from the state. */
function pruneSessionPins(state) {
  if (!state || !('sessionPins' in state)) return state;
  const known = new Set((state.projects || []).filter((p) => p && !p.staffOwner && !p.hq).map((p) => p.id));
  const next = cleanSessionPins(state.sessionPins).filter((p) => known.has(p.projectId));
  const { sessionPins: _old, ...rest } = state;
  return next.length ? { ...rest, sessionPins: next } : rest;
}

/** Pins (pin = true; the newest goes on top of the session pins) or unpins one session. Same state when nothing changes. */
function setSessionPin(state, entry, pin) {
  if (typeof entry?.sessionId !== 'string' || (pin && typeof entry?.projectId !== 'string')) return state;
  const sessionId = validSessionId(entry.sessionId.trim());
  if (!sessionId) return state;
  const cur = cleanSessionPins(state.sessionPins);
  const has = cur.some((p) => p.sessionId === sessionId);
  if (pin === has) return state;
  if (pin && !(state.projects || []).some((p) => p && p.id === entry.projectId && !p.staffOwner && !p.hq)) return state;
  const next = pin ? cleanSessionPins([{ ...entry, sessionId }, ...cur]) : cur.filter((p) => p.sessionId !== sessionId);
  return pruneSessionPins({ ...state, sessionPins: next });
}

module.exports = { cleanPinned, prunePinned, setPinned, cleanSessionPins, pruneSessionPins, setSessionPin, SESSION_PINS_MAX };
