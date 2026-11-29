'use strict';
// Phone asks for TERMINAL (pty) Claude tabs: pure helpers (no Electron; tested with node --test).
//
// Signal (hook based, no screen scraping): the plugin's PermissionRequest hook writes `stats.waiting`
// { kind: 'permission', tool, since } into the session's office file when a dialog opens and clears it when the tool
// runs or the turn ends; Claude itself writes `status: 'waiting'` into the tab's pid file. A tab is "at a prompt"
// only while BOTH say so. The hook cannot block for an answer from the app (it only records), so a permission is
// answered by typing the key Claude's TUI expects, and only after the same two files are read again just before.
// An AskUserQuestion record carries its questions (option labels only); a single single-choice question is answered
// by typing the option's number. Anything else (several questions, multi-select, "Other", a plan) is listed as
// `terminal` without options and answered on the Mac.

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

/** live: { sid, status, waiting } as read from the pid file and the office session. → the open prompt { tool, since, detail, guard, open, allow } or null. */
function openPrompt(live, redact) {
  const w = live?.waiting;
  if (!live || live.status !== 'waiting' || !live.sid) return null;
  if (!w || w.kind !== 'permission' || !Number.isFinite(w.since)) return null;
  const open = Array.isArray(w.open) ? w.open.length : 1;   // a record from an older plugin has no list: one request, nothing known about it
  let detail = typeof w.detail === 'string' ? w.detail.slice(0, 200) : '';
  // a Bash command that holds a secret (redaction changes it) or was cut short (a secret may sit in the lost part) never goes to a phone: only its tool name does, and the ask is deny-only
  const hidden = w.tool === 'Bash' && detail !== '' && typeof redact === 'function' && (redact(detail) !== detail || detail.length >= 200);
  if (hidden) detail = '(hidden)';
  const guard = w.guard === 'path' || w.guard === 'mail' ? w.guard : '';
  // Approve needs ONE open request whose content is known and which is neither a protected path nor a mail-guard ask;
  // with several dialogs open the key "1" could land on another one, and an unseen one must not be approved blind
  const allow = Boolean(w.open !== undefined && open === 1 && detail && !guard && !hidden);
  return { tool: typeof w.tool === 'string' ? w.tool : '', since: w.since, detail, guard, open, allow, questions: answerableQuestions(w, open) };
}

const MAX_OPTION_KEYS = 8;   // options 1..8 are chosen by their digit
/**
 * The questions of an AskUserQuestion prompt the phone may answer: ONE open request with ONE single-choice question of
 * 1..8 labelled options. Several dialogs, several questions (the TUI adds a review step), multi-select and free text
 * ("Other") have no safe key sequence: [] and they stay on the Mac.
 */
function answerableQuestions(w, open) {
  if (!QUESTION_TOOLS.has(w.tool) || open !== 1 || w.open === undefined || !Array.isArray(w.questions) || w.questions.length !== 1) return [];
  const q = w.questions[0];
  const opts = Array.isArray(q?.options) ? q.options : [];
  if (!q || typeof q.question !== 'string' || !q.question || q.multiSelect === true || opts.length < 1 || opts.length > MAX_OPTION_KEYS) return [];
  if (!opts.every((o) => o && typeof o.label === 'string' && o.label)) return [];
  return [{ question: q.question, header: typeof q.header === 'string' ? q.header : '', multiSelect: false, options: opts.map((o) => ({ label: o.label })) }];
}

/** The ask id of a tab's open prompt: stable while it is open, new for the next one. */
function termAskId(sid, since) {
  return `term:${String(sid).slice(0, 36)}:${since}`;
}

/** → the host-side ask (gui-session shape + terminal: true) for LW.buildCtlAsk, or null when the tab is not at a prompt. */
function termAskOf(live, redact) {
  const p = openPrompt(live, redact);
  if (!p) return null;
  return { id: termAskId(live.sid, p.since), kind: termAskKind(p.tool), name: p.tool, tool: p.tool, detail: p.detail, since: p.since, questions: p.questions, terminal: true, ...(p.allow ? {} : { allow: false }) };
}

/** An option pick on a single-question prompt → the digit that selects it in the TUI, or not-allowed (typed text, several picks, an option that is not there). */
function planQuestionKeys(p, answer) {
  if (p.questions.length !== 1 || !answer) return { ok: false, reason: 'not-allowed' };
  let index = -1;
  if (Array.isArray(answer.answers)) {
    const a = answer.answers;
    if (a.length !== 1 || a[0]?.q !== 0 || (a[0].other && String(a[0].other).trim()) || !Array.isArray(a[0].picks) || a[0].picks.length !== 1) return { ok: false, reason: 'not-allowed' };
    index = a[0].picks[0];
  } else if (typeof answer.option === 'string' && /^\d$/.test(answer.option)) index = Number(answer.option);   // an older phone's short option list is the first question's
  if (!Number.isInteger(index) || index < 0 || index >= p.questions[0].options.length) return { ok: false, reason: 'not-allowed' };
  return { ok: true, keys: [String(index + 1)] };
}

/**
 * A phone's answer to a terminal ask → { ok: true, keys } or { ok: false, reason } ('stale' | 'not-allowed').
 * `live` must be read fresh (right now): when the prompt is gone or another one is open, no key is produced.
 */
function planTermAnswer(askId, answer, live, redact) {
  const p = openPrompt(live, redact);
  if (!p || termAskId(live.sid, p.since) !== askId) return { ok: false, reason: 'stale' };
  const kind = termAskKind(p.tool);
  if (kind === 'question') return planQuestionKeys(p, answer);
  if (kind !== 'permission') return { ok: false, reason: 'not-allowed' };   // plans: on the Mac
  const d = answer && answer.decision;
  if (d === 'allow') return p.allow ? { ok: true, keys: [KEY_ALLOW] } : { ok: false, reason: 'not-allowed' };   // deny-only: an old phone's allow is refused
  if (d === 'deny') return { ok: true, keys: [KEY_DENY] };
  return { ok: false, reason: 'not-allowed' };   // typed text or choices have no safe key sequence
}

module.exports = { termAskKind, termAskId, termAskOf, planTermAnswer, KEY_ALLOW, KEY_DENY };
