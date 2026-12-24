// Project tab strip (renderer/app.js): short titles and the dragged order. Pure functions; the tab number stays the
// tab's identity, so ordering never renumbers anything.
import { displayTitle } from './session-title.mjs';

export const TITLE_WORDS = 4;
export const TITLE_CHARS = 24;

/** A title or first prompt → at most 4 words / 24 characters, with an ellipsis when something was left out. */
export function shortTitle(text) {
  const words = displayTitle(String(text || ''), '').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  let out = words.slice(0, TITLE_WORDS).join(' ');
  let cut = words.length > TITLE_WORDS;
  const chars = Array.from(out);
  if (chars.length > TITLE_CHARS) {
    let head = chars.slice(0, TITLE_CHARS - 1).join('');
    const space = head.lastIndexOf(' ');
    if (chars[TITLE_CHARS - 1] !== ' ' && space >= TITLE_CHARS / 2) head = head.slice(0, space);
    out = head;
    cut = true;
  }
  return cut ? `${out.replace(/[\s.,;:!?-]+$/, '')}…` : out;
}

/** The tab numbers as shown: the saved order first, tabs it does not name keep their place at the end. */
export function orderTabs(ns, saved) {
  const rest = new Set(ns);
  const out = [];
  for (const n of Array.isArray(saved) ? saved : []) if (rest.delete(n)) out.push(n);
  return [...out, ...rest];
}

/** Drop tab `from` before (or after) tab `to` → the new order; unchanged when either is not in it. */
export function moveTab(order, from, to, after) {
  if (from === to || !order.includes(from) || !order.includes(to)) return order.slice();
  const out = order.filter((n) => n !== from);
  out.splice(out.indexOf(to) + (after ? 1 : 0), 0, from);
  return out;
}

/**
 * One project's remembered titles { [n]: { sessionId, title } } updated with what the running tabs report now.
 * A tab that reports nothing (stopped, asleep, app just started) keeps its title; a running tab without a title keeps it
 * only when it reports the same conversation (a reused tab number must not inherit it); gone tabs are dropped.
 */
export function mergeTitles(cached, ns, live) {
  const out = {};
  for (const n of ns) {
    const now = live?.[n];
    const was = cached?.[n];
    if (now?.title) out[n] = { sessionId: now.sessionId || '', title: now.title };
    else if (was && (!now || now.sessionId === was.sessionId)) out[n] = was;
  }
  return out;
}

/**
 * The remembered titles and orders (both keyed by project id) after tabs:close answered `result` for tab n. Only a
 * closed tab is forgotten: a restarted one (its worktree could not be removed) keeps its title and position. Tab 1
 * keeps its position, since it comes back under the same number.
 */
export function forgetTab(titles, order, projectId, n, result) {
  if (!result?.closed) return { titles, order };
  const own = { ...titles[projectId] };
  delete own[n];
  return {
    titles: { ...titles, [projectId]: own },
    order: n === 1 || !order[projectId] ? order : { ...order, [projectId]: order[projectId].filter((x) => x !== n) },
  };
}

/** Both maps cut down to the projects and tab numbers that exist: tabNs = { [projectId]: [n] }. */
export function pruneTabMaps(titles, order, tabNs) {
  const keptTitles = {};
  const keptOrder = {};
  for (const [id, ns] of Object.entries(tabNs)) {
    if (titles[id]) keptTitles[id] = Object.fromEntries(Object.entries(titles[id]).filter(([n]) => ns.includes(Number(n))));
    if (order[id]) keptOrder[id] = order[id].filter((n) => ns.includes(n));
  }
  return { titles: keptTitles, order: keptOrder };
}
