'use strict';
// Account handling for a team member's chat line OUTSIDE any project (contract: staff account rules).
// The line starts on the Default account (no accountId); at a usage limit it moves, automatically and without a
// cap, to the most suitable other account (the emptiest one that is logged in and not limited), else it waits for
// the earliest reset. The runtime choice lives in state.teamAccounts ({ [memberId]: accountId }).
const FB = require('./fallback.js');

/** The account a member's line runs on now: its runtime choice while that account still exists, else '' (Default). */
function lineAccountOf(state, memberId) {
  const id = state?.teamAccounts?.[memberId];
  return typeof id === 'string' && id && Array.isArray(state.accounts) && state.accounts.some((a) => a.id === id) ? id : '';
}

/** state with the member's line moved to accountId (Default or an unknown id clears it). */
function withLineAccount(state, memberId, accountId) {
  const known = Array.isArray(state.accounts) && state.accounts.some((a) => a.id === accountId);
  const next = { ...(state.teamAccounts || {}) };
  if (known && accountId !== 'default') next[memberId] = accountId; else delete next[memberId];
  return { ...state, teamAccounts: next };
}

/** Accounts with the most remaining quota first (stable: ties keep the account order). */
function orderByRemaining(accounts, now = Date.now()) {
  return accounts
    .map((a, i) => ({ a, i, f: FB.fullness(a.usage, now) }))
    .sort((x, y) => x.f - y.f || x.i - y.i)
    .map((x) => x.a);
}

/**
 * Where a line at its limit goes: the other account with the most remaining quota (least FB.fullness) that is logged
 * in and not limited for the line's model; ties keep the account order. Reuses FB.planLimitMove (marks, model marks,
 * reset handling), so when every account is limited the answer is { wait, reason } (the earliest reset).
 * accounts: [{ id, provider, auth, usage }]. -> { id, model, step } | { wait, reason }
 */
function planLineMove({ current, accounts = [], model = null, marks = {}, modelMarks = {}, now = Date.now() }) {
  const ordered = orderByRemaining(accounts, now);
  return FB.planLimitMove({ choice: null, model, own: model, second: null, current, home: null, accounts: ordered, marks, modelMarks, now });
}

/**
 * The decision for a member line that hit a usage limit (main.js checkTeamLines). hit: { at, resetsAt }.
 * -> { stale, mark (null when stale), plan } where plan is planLineMove's answer.
 */
function decideLineLimit({ hit, current, accounts, model = null, marks = {}, modelMarks = {}, now = Date.now() }) {
  const stale = Number.isFinite(hit.resetsAt) && hit.resetsAt <= now;
  let mark = null;
  if (!stale) {
    const raw = FB.limitMark({ resets: Number.isFinite(hit.resetsAt) ? [hit.resetsAt] : [], seenAt: hit.at, now });
    mark = { ...raw, firmUntil: raw.until };
  }
  // the fresh mark counts for the current account before the move is planned (no A->B->A ping-pong)
  const withMark = mark ? { ...marks, [current]: mark } : marks;
  return { stale, mark, plan: planLineMove({ current, accounts, model, marks: withMark, modelMarks, now }) };
}

module.exports = { decideLineLimit, lineAccountOf, withLineAccount, orderByRemaining, planLineMove };
