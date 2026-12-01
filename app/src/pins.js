'use strict';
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

module.exports = { cleanPinned, prunePinned, setPinned };
