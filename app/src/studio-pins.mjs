// Studio: pinned sessions. They are stored in main state (state.sessionPins, src/pins.js, IPC studio:setSessionPin) and listed
// in the sidebar's Pinned section after the pinned projects. This module is the pure renderer side: finding each pin in the
// projects main sends.

/** @typedef {{ sessionId: string, projectId: string, title: string }} Pin */
/** @typedef {{ pin: Pin, projectId: string, projectName: string, title: string, at: number, ref: { n: number } | { sessionId: string }, running: boolean, ptyId: string }} PinnedRow */

const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');

/** @param {Pin[] | undefined} pins @param {string} sessionId */
export function isPinned(pins, sessionId) {
  return Boolean(sessionId) && (Array.isArray(pins) ? pins : []).some((p) => p.sessionId === sessionId);
}

/**
 * Each pin as a sidebar row, in pin order. A pinned session that runs in a tab opens that tab ({ n }); otherwise it is
 * reopened from its transcript ({ sessionId }). The live title wins over the one saved when it was pinned (a rename
 * shows). A pin whose project was removed is skipped. While a filter is typed only pins whose title or project match.
 * @param {Pin[] | undefined} pins
 * @param {{ id: string, name?: string, running?: any[], recent?: any[], closed?: any[] }[]} projects main's studio:sessions list
 * @param {{ query?: string, untitled?: string }} [o]
 * @returns {PinnedRow[]}
 */
export function pinnedRows(pins, projects, { query = '', untitled = '' } = {}) {
  const byId = new Map((Array.isArray(projects) ? projects : []).filter((p) => p && typeof p.id === 'string').map((p) => [p.id, p]));
  const q = String(query).trim().toLowerCase();
  const out = [];
  for (const pin of Array.isArray(pins) ? pins : []) {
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
