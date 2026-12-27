// The title bar's account-quota menu (renderer/quota-menu.js): the pure parts. Reads the same account objects the
// sidebar's accounts panel renders (`accounts:list`, each with `usage: { fiveHour, sevenDay, limited, updatedAt }`),
// so there is no second data source. Nothing here touches tokens, e-mail addresses or headers.

export const WARN_PCT = 80;
export const CRIT_PCT = 95;

/**
 * One predicate for "a logged-in account" (chipReading, blocksOf, chipVisible). 'checking' is a re-check in progress,
 * so it keeps the last known state (logged in) instead of hiding the chip or closing the menu.
 */
export const isLoggedIn = (a) => {
  const st = a?.auth?.state;
  return !st || st === 'in' || st === 'checking';
};

/** @param {any} w a quota window `{ pct, resetsAt }` */
const finite = (w) => w && Number.isFinite(w.pct);

/**
 * The windows of one account that count right now: a window whose reset time has passed has no reading (pct null):
 * usage since the reset is unknown (other clients share the quota), so it is never shown as 0 %.
 * @param {any} usage
 * @param {number} now
 * @returns {{ key: 'fiveHour' | 'week' | 'limit', pct: number | null, resetsAt: number | null, reset: boolean }[]}
 */
export function windowsOf(usage, now) {
  if (!usage) return [];
  /** @type {{ key: 'fiveHour' | 'week' | 'limit', pct: number | null, resetsAt: number | null, reset: boolean }[]} */
  const out = [];
  for (const [key, w] of /** @type {const} */ ([['fiveHour', usage.fiveHour], ['week', usage.sevenDay]])) {
    if (!finite(w)) continue;
    const reset = w.resetsAt != null && w.resetsAt <= now;
    out.push({ key, pct: reset ? null : Math.min(100, Math.max(0, Math.round(w.pct))), resetsAt: w.resetsAt ?? null, reset });
  }
  const l = usage.limited;
  if (l && l.resetsAt > now && !out.some((x) => (x.pct ?? 0) >= 100)) out.push({ key: 'limit', pct: 100, resetsAt: l.resetsAt, reset: false });
  return out;
}

/**
 * What the title-bar chip shows: one account (the active project's, else the default one, else the first logged-in one)
 * with its 5-hour and weekly windows. A missing window is null; `max` is its highest known %, or null.
 * @param {any[]} accounts
 * @param {string | null} activeAccountId
 * @param {number} now
 */
export function chipReading(accounts, activeAccountId, now) {
  const list = (accounts || []).filter(isLoggedIn);
  const account = list.find((a) => a.id === activeAccountId) || list.find((a) => a.id === 'default') || list[0];
  if (!account) return null;
  const windows = windowsOf(account.usage, now);
  const known = windows.flatMap((w) => (w.pct == null ? [] : [w.pct]));
  return {
    account,
    fiveHour: windows.find((w) => w.key === 'fiveHour') || null,
    week: windows.find((w) => w.key === 'week') || null,
    max: known.length ? Math.max(...known) : null,
    limit: windows.find((w) => w.key === 'limit') || null,
    nextResetAt: windows.reduce((min, w) => (w.pct != null && w.resetsAt != null && (min == null || w.resetsAt < min) ? w.resetsAt : min), /** @type {number | null} */ (null)),
  };
}

/**
 * One-shot timer that runs `run` when the shown reading expires, so an idle window redraws it.
 * Each `schedule` call replaces the previous timer; null only clears it.
 * @param {() => void} run
 * @param {{ set?: (fn: () => void, ms: number) => any, clear?: (id: any) => void }} [timers]
 */
export function resetTimer(run, { set = (fn, ms) => globalThis.setTimeout(fn, ms), clear = (id) => globalThis.clearTimeout(id) } = {}) {
  /** @type {any} */
  let id = null;
  return {
    /** @param {number | null | undefined} at @param {number} now */
    schedule(at, now) {
      if (id != null) clear(id);
      id = at == null ? null : set(run, Math.min(Math.max(0, at - now), 2 ** 31 - 1));
    },
  };
}

/**
 * A function to call with the current value on every redraw: `run` fires only when the value differs from the last one.
 * @param {(value: any) => void} run
 */
export function onValueChange(run) {
  /** @type {any} */
  let last;
  return (/** @type {any} */ value) => {
    if (value === last) return;
    last = value;
    run(value);
  };
}

/** @returns {'normal' | 'warn' | 'crit'} */
export function levelOf(pct) {
  if (pct == null || !Number.isFinite(pct)) return 'normal';
  return pct >= CRIT_PCT ? 'crit' : pct >= WARN_PCT ? 'warn' : 'normal';
}

/**
 * Time left until a reset as `{ unit, h, m }` for the locale to word: under a minute counts as 1 minute.
 * @returns {{ d: number, h: number, m: number } | null} null when the time is unknown or has passed
 */
export function untilReset(resetsAt, now) {
  if (resetsAt == null || !Number.isFinite(resetsAt) || resetsAt <= now) return null;
  const mins = Math.max(1, Math.ceil((resetsAt - now) / 60000));
  return { d: Math.floor(mins / 1440), h: Math.floor((mins % 1440) / 60), m: mins % 60 };
}

/** "2h 10m", "45m", "1d 3h" (units are compact and the same in every language). */
export function resetDuration(resetsAt, now) {
  const x = untilReset(resetsAt, now);
  if (!x) return '';
  if (x.d) return x.h ? `${x.d}d ${x.h}h` : `${x.d}d`;
  if (x.h) return x.m ? `${x.h}h ${x.m}m` : `${x.h}h`;
  return `${x.m}m`;
}

/**
 * The menu's blocks: accounts with a reading and a logged-in state, the active project's account first.
 * @param {any[]} accounts
 * @param {string | null} activeAccountId
 * @param {number} now
 */
export function blocksOf(accounts, activeAccountId, now) {
  const rows = [];
  for (const a of accounts || []) {
    if (!isLoggedIn(a)) continue;
    const windows = windowsOf(a?.usage, now);
    if (!windows.length) continue;
    rows.push({ id: a.id, label: a.label, engine: a.engine || 'claude', active: a.id === activeAccountId, windows });
  }
  return rows.sort((x, y) => Number(y.active) - Number(x.active));
}

/** The chip shows while at least one account is logged in or being re-checked (icon only until its reading arrives); otherwise it hides. */
export function chipVisible(accounts) {
  return (accounts || []).some(isLoggedIn);
}
