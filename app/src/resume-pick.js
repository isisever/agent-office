// Which conversation a Claude tab continues when the app starts it (pure, tested in test/resume-pick.test.cjs).
// A GUI chat reads its transcript, so a tab that starts a different session shows an empty chat.
'use strict';

/**
 * @param {{ kind: 'main'|'plain'|'worktree'|'desk', resume: boolean, savedSid?: string, savedTranscript: boolean,
 *   claimed?: Iterable<string>, hasHistory: boolean, worktree?: boolean }} o
 *   savedTranscript: the saved id's transcript exists in THIS tab's own folder (not the account-wide fallback).
 *   claimed: ids another tab of the project already resumes or runs.
 *   worktree: a desk that runs in a worktree keeps the old --continue fallback.
 * @returns {{ args: string[], clear: boolean }} args: ['--resume', sid] | ['--continue'] | [] (fresh); clear: drop the saved id.
 */
function pickResume({ kind, resume, savedSid = '', savedTranscript, claimed = [], hasHistory, worktree = false }) {
  const taken = new Set(claimed);
  if (kind === 'desk') return savedSid && savedTranscript ? { args: ['--resume', savedSid], clear: false } : { args: worktree && resume && hasHistory ? ['--continue'] : [], clear: false };
  if (kind === 'worktree') return { args: resume && hasHistory ? ['--continue'] : [], clear: false };
  if (!resume) return { args: [], clear: false };
  if (savedSid) {
    if (taken.has(savedSid)) return { args: [], clear: true };   // another tab has it: this one starts fresh
    if (savedTranscript) return { args: ['--resume', savedSid], clear: false };
  }
  // no usable saved id: the main tab keeps its old rule (the folder's newest session); a plain tab starts fresh
  return { args: kind === 'main' && hasHistory ? ['--continue'] : [], clear: Boolean(savedSid) };
}

module.exports = { pickResume };
