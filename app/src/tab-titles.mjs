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
 * A tab that reports nothing (stopped, asleep, app just started) keeps its title; a tab in another conversation without
 * a title yet loses the old one; tabs that no longer exist are dropped.
 */
export function mergeTitles(cached, ns, live) {
  const out = {};
  for (const n of ns) {
    const now = live?.[n];
    const was = cached?.[n];
    if (now?.title) out[n] = { sessionId: now.sessionId || '', title: now.title };
    else if (was && (!now?.sessionId || now.sessionId === was.sessionId)) out[n] = was;
  }
  return out;
}
