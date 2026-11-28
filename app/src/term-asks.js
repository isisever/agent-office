'use strict';
// Phone asks for TERMINAL (pty) Claude tabs: pure helpers (no Electron; tested with node --test).
//
// Signal (hook based, no screen scraping): the plugin's PermissionRequest hook writes `stats.waiting`
// { kind: 'permission', tool, since } into the session's office file when a dialog opens and clears it when the tool
// runs or the turn ends; Claude itself writes `status: 'waiting'` into the tab's pid file. A tab is "at a prompt"
// only while BOTH say so. The hook cannot block for an answer from the app (it only records), so a permission is
// answered by typing the key Claude's TUI expects, and only after the same two files are read again just before.
// A question (AskUserQuestion) or a plan has no tool input in the hook record, so it is listed as `terminal`
// without options and answered on the Mac.

const PLAN_TOOLS = new Set(['ExitPlanMode']);
const QUESTION_TOOLS = new Set(['AskUserQuestion']);
const KEY_ALLOW = '1';
const KEY_DENY = '\x1b';

/** The ask kind of a prompt on a tool: 'question' | 'plan' | 'permission'. */
function termAskKind(tool) {
  if (QUESTION_TOOLS.has(tool)) return 'question';
  if (PLAN_TOOLS.has(tool)) return 'plan';
  return 'permission';
}

/** live: { sid, status, waiting } as read from the pid file and the office session. → the open prompt { tool, since } or null. */
function openPrompt(live) {
  const w = live?.waiting;
  if (!live || live.status !== 'waiting' || !live.sid) return null;
  if (!w || w.kind !== 'permission' || !Number.isFinite(w.since)) return null;
  return { tool: typeof w.tool === 'string' ? w.tool : '', since: w.since };
}

/** The ask id of a tab's open prompt: stable while it is open, new for the next one. */
function termAskId(sid, since) {
  return `term:${String(sid).slice(0, 36)}:${since}`;
}

/** → the host-side ask (gui-session shape + terminal: true) for LW.buildCtlAsk, or null when the tab is not at a prompt. */
function termAskOf(live) {
  const p = openPrompt(live);
  if (!p) return null;
  return { id: termAskId(live.sid, p.since), kind: termAskKind(p.tool), name: p.tool, tool: p.tool, detail: '', since: p.since, questions: [], terminal: true };
}

/**
 * A phone's answer to a terminal ask → { ok: true, keys } or { ok: false, reason } ('stale' | 'not-allowed').
 * `live` must be read fresh (right now): when the prompt is gone or another one is open, no key is produced.
 */
function planTermAnswer(askId, answer, live) {
  const p = openPrompt(live);
  if (!p || termAskId(live.sid, p.since) !== askId) return { ok: false, reason: 'stale' };
  if (termAskKind(p.tool) !== 'permission') return { ok: false, reason: 'not-allowed' };   // questions and plans: on the Mac
  const d = answer && answer.decision;
  if (d === 'allow') return { ok: true, keys: [KEY_ALLOW] };
  if (d === 'deny') return { ok: true, keys: [KEY_DENY] };
  return { ok: false, reason: 'not-allowed' };   // typed text or choices have no safe key sequence
}

module.exports = { termAskKind, termAskId, termAskOf, planTermAnswer, KEY_ALLOW, KEY_DENY };
