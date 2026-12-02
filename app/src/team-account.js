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

/** Does the account have a usage reading (a quota window with a percentage)? */
const hasUsage = (a) => [a?.usage?.fiveHour, a?.usage?.sevenDay].some((w) => w && Number.isFinite(w.pct));

/** Accounts with the most remaining quota first; accounts with no usage reading come after the known ones (stable). */
function orderByRemaining(accounts, now = Date.now()) {
  return accounts
    .map((a, i) => ({ a, i, known: hasUsage(a), f: FB.fullness(a.usage, now) }))
    .sort((x, y) => Number(y.known) - Number(x.known) || x.f - y.f || x.i - y.i)
    .map((x) => x.a);
}

/**
 * Where a line at its limit goes: the other account with the most remaining quota (least FB.fullness) that is logged
 * in and not limited for the line's model. Reuses FB.planLimitMove (marks, model marks, reset handling), so when
 * every other account is limited the answer is { wait, reason } (the earliest reset).
 * accounts: [{ id, provider, auth, usage }]. -> { id, model, step } | { wait, reason }
 */
function planLineMove({ current, accounts = [], model = null, marks = {}, modelMarks = {}, now = Date.now() }) {
  return FB.planLimitMove({ choice: null, model, own: model, second: null, current, home: null, accounts: orderByRemaining(accounts, now), marks, modelMarks, now });
}

/**
 * The decision for a member line that hit a usage limit (main.js checkTeamLines). hit: { at, resetsAt, type, text }.
 * -> { stale, mark (null when stale), family, keep, selfFree, plan }
 * keep: the hit is another model's own limit (a sub-agent): the mark is kept, the line stays where it is.
 * selfFree: no other account is free but the current one is (its reset passed first): the line carries on in place.
 * An unknown line model uses the hit's family, so a model-only mark still keeps the line from moving back (no A->B->A).
 */
function decideLineLimit({ hit, current, accounts, model = null, marks = {}, modelMarks = {}, now = Date.now() }) {
  const stale = Number.isFinite(hit.resetsAt) && hit.resetsAt <= now;
  const family = FB.limitFamily(hit);
  let mark = null;
  let marks2 = marks;
  let modelMarks2 = modelMarks;
  if (!stale) {
    const raw = FB.limitMark({ resets: Number.isFinite(hit.resetsAt) ? [hit.resetsAt] : [], seenAt: hit.at, now });
    mark = { ...raw, firmUntil: raw.until };
    if (family) modelMarks2 = { ...modelMarks, [FB.modelMarkKey(current, family)]: mark }; else marks2 = { ...marks, [current]: mark };
  }
  const own = FB.modelFamily(model);
  if (!stale && family && own && family !== own) return { stale, mark, family, keep: true, selfFree: false, plan: null };
  const effModel = model || family || null;
  const plan = planLineMove({ current, accounts, model: effModel, marks: marks2, modelMarks: modelMarks2, now });
  const cur = accounts.find((a) => a.id === current);
  const selfFree = !plan.id && !FB.limitedUntil({ usage: cur?.usage, mark: marks2[current], now }) && !FB.modelLimitedUntil(modelMarks2, current, FB.modelFamily(effModel), now);
  return { stale, mark, family, keep: false, selfFree, plan };
}

/** The runtime choices kept in state.teamAccounts: only members given and accounts that still exist (Default is never stored). */
function normalizeTeamAccounts(raw, accounts) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [m, id] of Object.entries(raw)) if (typeof id === 'string' && id !== 'default' && Array.isArray(accounts) && accounts.some((a) => a.id === id)) out[m] = id;
  return out;
}

/** One-time: personal workspaces made on the member's own account move to Default (flag state.personalAcctMigrated). */
function migratePersonal(state) {
  if (state.personalAcctMigrated === true) return state;
  const projects = (state.projects || []).map((p) => {
    if (!p.staffOwner || !p.accountId || p.accountId === 'default') return p;
    const { homeAccount: _h, ...rest } = p;
    return { ...rest, accountId: 'default' };
  });
  return { ...state, projects, personalAcctMigrated: true };
}

module.exports = { decideLineLimit, lineAccountOf, withLineAccount, normalizeTeamAccounts, migratePersonal, orderByRemaining, planLineMove };
