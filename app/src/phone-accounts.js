'use strict';
// The account quota list a paired phone shows (wire message 'ctl-accounts-state'). Read-only, built from the same
// account objects the desktop sidebar renders (`accounts:list`). Only an allow-list of names and numbers is copied:
// never tokens, e-mail addresses, config folders, headers or any other field of an account.

const MAX_ACCOUNTS = 12;
const STATES = ['in', 'out', 'checking', 'error'];

const pct = (v) => (Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : null);

/** One quota window `{ pct, resetsAt }` → `{ pct, left, resetsAt? }`; a window past its reset reads 0 % used. */
function windowOf(w, now) {
  const used = pct(w?.pct);
  if (used == null) return null;
  const resetsAt = Number.isFinite(w.resetsAt) ? Math.round(w.resetsAt) : null;
  const u = resetsAt != null && resetsAt <= now ? 0 : used;
  return { pct: u, left: 100 - u, ...(resetsAt != null ? { resetsAt } : {}) };
}

/**
 * @param {any[]} accounts the app's account list (with `auth` and `usage`)
 * @param {number} [now]
 * @returns {{ id: string, label: string, engine?: string, state: string, fiveHour?: object, week?: object, limitedUntil?: number, updatedAt?: number }[]}
 */
function phoneAccounts(accounts, now = Date.now()) {
  const out = [];
  for (const a of Array.isArray(accounts) ? accounts : []) {
    if (!a || typeof a.id !== 'string' || typeof a.label !== 'string') continue;
    const st = a.auth?.state;
    const row = { id: a.id.slice(0, 64), label: a.label.slice(0, 64), state: STATES.includes(st) ? st : 'in' };
    if (typeof a.engine === 'string' && /^[a-z0-9_-]{1,24}$/i.test(a.engine)) row.engine = a.engine;
    const u = a.usage;
    if (u && typeof u === 'object') {
      const five = windowOf(u.fiveHour, now);
      const week = windowOf(u.sevenDay, now);
      if (five) row.fiveHour = five;
      if (week) row.week = week;
      if (u.limited && Number.isFinite(u.limited.resetsAt) && u.limited.resetsAt > now) row.limitedUntil = Math.round(u.limited.resetsAt);
      if (Number.isFinite(u.updatedAt)) row.updatedAt = Math.round(u.updatedAt);
    }
    out.push(row);
    if (out.length >= MAX_ACCOUNTS) break;
  }
  return out;
}

module.exports = { phoneAccounts, MAX_ACCOUNTS };
