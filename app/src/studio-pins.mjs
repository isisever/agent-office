// Studio: sessions the person pins. They are listed in a "Pinned" block at the top of the sidebar, above the projects,
// and stay in their project's list too. The pins are kept on this computer (localStorage, renderer/studio.js); this module
// is the pure part: reading the stored list, pinning and unpinning, and finding each pin in the projects main sends.

/** At most this many pins are kept; pinning one more drops the oldest. */
export const PINS_MAX = 30;

/**
 * @typedef {{ sessionId: string, projectId: string, title: string }} Pin
 * @typedef {{ pin: Pin, projectId: string, projectName: string, title: string, at: number, ref: { n: number } | { sessionId: string }, running: boolean, ptyId: string }} PinnedRow
 */

const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');

/**
 * The stored pins, cleaned: entries without a session or project id are dropped, duplicates keep the first.
 * @param {unknown} raw the parsed localStorage value
 * @returns {Pin[]}
 */
export function readPins(raw) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(raw) ? raw : []) {
    const sessionId = str(p?.sessionId).trim();
    const projectId = str(p?.projectId).trim();
    if (!sessionId || !projectId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    out.push({ sessionId, projectId, title: str(p?.title).slice(0, 200) });
  }
  return out.slice(0, PINS_MAX);
}

/** @param {Pin[]} pins @param {string} sessionId */
export function isPinned(pins, sessionId) {
  return Boolean(sessionId) && (Array.isArray(pins) ? pins : []).some((p) => p.sessionId === sessionId);
}

/**
 * Pin a session (it goes to the top) or, when it is pinned already, unpin it. Returns a new list.
 * @param {Pin[]} pins @param {Pin} entry
 * @returns {Pin[]}
 */
export function togglePin(pins, entry) {
  const list = readPins(pins);
  const sessionId = str(entry?.sessionId).trim();
  if (!sessionId) return list;
  if (isPinned(list, sessionId)) return list.filter((p) => p.sessionId !== sessionId);
  return readPins([{ ...entry, sessionId }, ...list]);
}

/**
 * Each pin as a sidebar row, in pin order. A pinned session that runs in a tab opens that tab ({ n }); otherwise it is
 * reopened from its transcript ({ sessionId }). The live title wins over the one saved when it was pinned (a rename
 * shows). A pin whose project was removed is skipped. While a filter is typed only pins whose title or project match.
 * @param {Pin[]} pins
 * @param {{ id: string, name?: string, running?: any[], recent?: any[], closed?: any[] }[]} projects main's studio:sessions list
 * @param {{ query?: string, untitled?: string }} [o]
 * @returns {PinnedRow[]}
 */
export function pinnedRows(pins, projects, { query = '', untitled = '' } = {}) {
  const byId = new Map((Array.isArray(projects) ? projects : []).filter((p) => p && typeof p.id === 'string').map((p) => [p.id, p]));
  const q = String(query).trim().toLowerCase();
  const out = [];
  for (const pin of readPins(pins)) {
    const p = byId.get(pin.projectId);
    if (!p) continue;
    const live = (Array.isArray(p.running) ? p.running : []).find((s) => s && s.sessionId === pin.sessionId && Number.isInteger(s.n));
    const saved = live ? null : [...(Array.isArray(p.recent) ? p.recent : []), ...(Array.isArray(p.closed) ? p.closed : [])].find((r) => r && r.sessionId === pin.sessionId);
    const title = str(live?.title) || str(saved?.title) || pin.title || untitled;
    const projectName = str(p.name);
    if (q && !`${title}\n${projectName}`.toLowerCase().includes(q)) continue;
    out.push({ pin, projectId: p.id, projectName, title, at: Number((live || saved)?.at) || 0,
      ref: live ? { n: live.n } : { sessionId: pin.sessionId }, running: Boolean(live), ptyId: str(live?.ptyId) });
  }
  return out;
}
