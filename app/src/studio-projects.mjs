// Studio experience (contract v3.150): the pure parts of the flat Projects list. renderer/studio.js draws what these return.
// One row per project (no nesting), group headings are plain labels (studio-order.mjs), a project's sessions show only
// while it is expanded, and the owning account is a small muted tag instead of a level.

/**
 * Should rows show an account tag? Only when the projects belong to more than one account; with a single account the
 * tag would repeat on every row and add noise.
 * @param {{ account?: string }[]} groups
 */
export function showAccountTags(groups) {
  const seen = new Set();
  for (const g of Array.isArray(groups) ? groups : []) if (g && g.account) seen.add(g.account);
  return seen.size > 1;
}

/**
 * The view of one project row: whether its sessions are listed, how many sessions it has, and what needs attention.
 * While a filter is typed every project with matches is expanded so the matching sessions are visible.
 * `needsYou` = the manager's permission prompt or any waiting session; `busy` = a turn runs and nothing waits;
 * `doneUnseen` = the manager finished and the person has not looked yet.
 * @param {{ id: string, running?: any[], recent?: any[], attention?: string | null }} g a studioGroups() entry
 * @param {{ closed?: Set<string>, query?: string, closedCount?: number }} [o] closedCount = closed tabs + today's ended workers
 * @returns {{ expanded: boolean, expandable: boolean, count: number, live: boolean, busy: boolean, needsYou: boolean,
 *   waitingCount: number, doneUnseen: boolean }}
 */
export function projectRowView(g, { closed = new Set(), query = '', closedCount = 0 } = {}) {
  const running = Array.isArray(g.running) ? g.running : [];
  const recent = Array.isArray(g.recent) ? g.recent : [];
  const count = running.length + recent.length;
  // a project with only closed tabs / ended workers is still expandable: its collapsed "Closed sessions" group lives inside
  const expandable = count + (Number.isFinite(closedCount) && closedCount > 0 ? closedCount : 0) > 0;
  const expanded = expandable && (Boolean(String(query).trim()) || !closed.has(g.id));
  const waitingCount = running.filter((s) => s && s.waiting).length;
  const needsYou = g.attention === 'permission' || waitingCount > 0;
  return {
    expanded, expandable, count,
    live: running.some((s) => s && s.isRunning),
    busy: running.some((s) => s && s.busy && !s.waiting),
    needsYou,
    waitingCount: waitingCount || (g.attention === 'permission' ? 1 : 0),
    doneUnseen: g.attention === 'done',
  };
}

/**
 * What a project head shows. One state at most, by priority: needs you > running > done-unseen > nothing.
 * 'needs' = framed head (collapsed, or no waiting session is visible); 'needs-child' = expanded with the waiting session
 * listed (the session is framed, the head only gets a left accent bar); 'working' = spinner; 'done' = bold name + check.
 * @param {ReturnType<typeof projectRowView>} v @param {{ running?: any[] }} g
 * @returns {'needs' | 'needs-child' | 'working' | 'done' | ''}
 */
export function projectHeadState(v, g) {
  if (v.needsYou) {
    const childVisible = v.expanded && (Array.isArray(g.running) ? g.running : []).some((s) => s && s.waiting);
    return childVisible ? 'needs-child' : 'needs';
  }
  if (v.busy) return 'working';
  if (v.doneUnseen) return 'done';
  return '';
}

/**
 * A local session row's state, by priority: needs you > running > asleep > ''. An idle open process shows nothing.
 * @param {{ waiting?: boolean, busy?: boolean, isAsleep?: boolean }} s
 * @returns {'needs' | 'working' | 'asleep' | ''}
 */
export function sessionRowState(s) {
  if (s && s.waiting) return 'needs';
  if (s && s.busy) return 'working';
  if (s && s.isAsleep) return 'asleep';
  return '';
}

/**
 * The project ids whose needs-you state just turned on (false -> true), for the one polite live-region announcement.
 * @param {Set<string>} before ids that needed you at the previous draw @param {Set<string>} now ids that need you now
 * @returns {string[]}
 */
export function newlyNeedingYou(before, now) {
  return [...now].filter((id) => !before.has(id));
}

/**
 * Keyboard rule of the filter box: Esc with text clears it (and is consumed); Esc on an empty box is left alone.
 * @param {string} key @param {string} value
 * @returns {boolean} true when the box should be cleared
 */
export function escClearsFilter(key, value) {
  return key === 'Escape' && String(value ?? '') !== '';
}

/**
 * v3.162 What clicking a project's name opens: its first session. A running or asleep tab first (the list's first row),
 * else the most recent saved/transcript session (reopened in a new tab), else nothing (the project is only selected).
 * @param {{ running?: { n: number }[], recent?: { sessionId: string }[] }} g a studioGroups() entry
 * @returns {{ n: number } | { sessionId: string } | null}
 */
export function projectClickTarget(g) {
  const running = Array.isArray(g?.running) ? g.running : [];
  if (running.length && Number.isInteger(running[0]?.n)) return { n: running[0].n };
  const recent = Array.isArray(g?.recent) ? g.recent : [];
  if (recent.length && typeof recent[0]?.sessionId === 'string' && recent[0].sessionId) return { sessionId: recent[0].sessionId };
  return null;
}

/** How many recent sessions a project lists before "Show more", and how many more each click reveals. */
export const RECENT_PAGE = 10;

/**
 * Which recent sessions an expanded project lists. Main sends up to RECENT_LISTED (src/studio.js) per project; the sidebar
 * shows the first `shown` of them and a "Show more (rest)" row for the others. While a filter is typed every match is
 * listed, so a search never hides an older session behind the button.
 * @template T
 * @param {T[]} list the project's recent sessions, newest first
 * @param {number} [shown] how many the person has revealed (at least RECENT_PAGE)
 * @param {string} [query] the sidebar filter
 * @returns {{ rows: T[], rest: number, canLess: boolean }} `canLess` = more than one page is open (offer "Show less")
 */
export function recentPage(list, shown = RECENT_PAGE, query = '') {
  const all = Array.isArray(list) ? list : [];
  if (String(query).trim()) return { rows: all, rest: 0, canLess: false };
  const n = Math.max(RECENT_PAGE, Math.floor(Number(shown)) || 0);
  return { rows: all.slice(0, n), rest: Math.max(0, all.length - n), canLess: n > RECENT_PAGE && all.length > RECENT_PAGE };
}

/** Whether a Studio project row offers Delete: never HQ, a staff member's personal workspace or a remote row. */
export function canRemoveRow(g) {
  return Boolean(g) && !g.hq && !g.staffOwner && !g.remote && !g.key;
}
