// Which conversation a Claude tab continues when the app starts it (pure, tested in test/resume-pick.test.cjs).
// A GUI chat reads its transcript, so a tab that starts a different session shows an empty chat.
'use strict';

/**
 * @param {{ kind: 'main'|'plain'|'worktree'|'desk', resume: boolean, savedSid?: string, savedTranscript: boolean,
 *   claimed?: Iterable<string>, hasHistory: boolean, worktree?: boolean, newestFirst?: (() => string[]) | null, fresh?: boolean }} o
 *   savedTranscript: the saved id's transcript exists in THIS tab's own folder (not the account-wide fallback).
 *   claimed: ids another tab of the project already resumes or runs.
 *   newestFirst: the folder's session ids, newest first (the main tab's --continue target is the first).
 *   worktree: a desk that runs in a worktree keeps the old --continue fallback.
 *   fresh: a desk that HQ starts for an order begins a new conversation (the person's own Talk start keeps resuming).
 * @returns {{ args: string[], clear: boolean }} args: ['--resume', sid] | ['--continue'] | [] (fresh); clear: drop the saved id.
 */
function pickResume({ kind, resume, savedSid = '', savedTranscript, claimed = [], hasHistory, worktree = false, newestFirst = null, fresh = false }) {
  const taken = new Set(claimed);
  if (kind === 'desk' && fresh) return { args: [], clear: false };
  if (kind === 'desk') return savedSid && savedTranscript ? { args: ['--resume', savedSid], clear: false } : { args: worktree && resume && hasHistory ? ['--continue'] : [], clear: false };
  if (kind === 'worktree') return { args: resume && hasHistory ? ['--continue'] : [], clear: false };
  if (!resume) return { args: [], clear: Boolean(savedSid) };   // the setting is off: start fresh and forget the stale id
  if (savedSid) {
    if (taken.has(savedSid)) return { args: [], clear: true };   // another tab has it: this one starts fresh
    if (savedTranscript) return { args: ['--resume', savedSid], clear: false };
  }
  const clear = Boolean(savedSid);
  if (kind !== 'main') return { args: [], clear };
  // the main tab's old rule is the folder's newest session (--continue); when another tab holds that one, take the
  // newest session nobody holds, or start fresh
  if (typeof newestFirst === 'function') {
    const ids = newestFirst() || [];
    if (!ids.length) return { args: [], clear };
    const free = ids.find((x) => !taken.has(x));   // the newest id nobody holds (named, so the CLI's own newest can't disagree)
    return { args: free ? ['--resume', free] : [], clear };
  }
  return { args: hasHistory ? ['--continue'] : [], clear };
}

/**
 * The ids other tabs of a project already hold when tab `selfN` starts: the live ones plus the saved ones of the tabs
 * before it in order (the main tab first). A tab's own id is never in it.
 * @param {{ live: Iterable<string>, order: number[], selfN: number, savedOf: (n: number) => string | undefined, main?: boolean }} o
 */
function claimedFor({ live, order, selfN, savedOf, main = false }) {
  const out = new Set(live);
  for (const n of order) {
    if (n === selfN) { if (main) continue; break; }   // the main tab falls back to a folder-wide pick: every other tab's id is taken
    const s = savedOf(n);
    if (s) out.add(s);
  }
  return out;
}

/**
 * One id lives on one tab: walking the tabs in order (main first), a repeated id is dropped.
 * @param {{ n: number, saved?: string, live?: string }[]} tabs in order; live (a running tab's own id) wins over saved
 * @returns {{ n: number, sid: string }[]} the id each tab keeps ('' = none)
 */
function dedupeSessions(tabs) {
  const seen = new Set();
  return tabs.map(({ n, saved = '', live = '' }) => {
    let sid = live || saved || '';
    if (sid && seen.has(sid)) sid = '';
    else if (sid) seen.add(sid);
    return { n, sid };
  });
}

module.exports = { pickResume, claimedFor, dedupeSessions };
