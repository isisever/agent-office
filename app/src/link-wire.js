// Device link wire and pairing protocol (contract v3.28 pairing, v3.121 phone controller), shared by the desktop
// (src/link-core.js, Node crypto) and the iPhone worklet (ios/core, crypto-shim on sodium-native). No Node built-ins,
// no Buffer: crypto is injected by createWire, bytes are Uint8Array, text goes through TextEncoder/TextDecoder.
'use strict';

const PAIR_TTL_MS = 10 * 60 * 1000;      // a pairing code lives 10 minutes
const MAX_FRAME = 64 * 1024;              // one message on the wire (bytes); a longer line closes the connection
const MAX_COMMAND = 8 * 1024;             // a remote command's text (UTF-8 bytes)
const MAX_NAME = 40;                      // device names
const CODE_WORDS = 5;                     // 5 words of 256 = 40 bits, stretched by scrypt (see pairSecrets)
// scrypt parameters of the pairing code: changing any of them breaks pairing with every older build
const PAIR_SALT = 'agent-office/link/pair/v1';
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// 256 short, distinct, easy-to-type English words: a code word is one byte.
const WORDS = (
  'acid aged also area army away baby back bake ball band bank barn base bath bead beam bean bear beef bell belt ' +
  'bend best bike bird bite blue boat body bold bone book boot bowl brew bulb bush cake calm camp card care cart ' +
  'case cash cave cell chef chin city clay clip club coal coat code coin cold cook cool copy cord corn cost crab ' +
  'crew crop cube cure dark dart dash data dawn deal deck deep deer desk dial dice dish dock door dove draw drum ' +
  'duck dune dust easy edge epic exit face fact fair farm fast fern film fire fish flag flat flow foam fold folk ' +
  'food fork form fort frog fuel game gate gear gift glow glue goat gold golf good gown grid grin gulf hair half ' +
  'hall hand harp hawk heat herb hero hill hint hive hold hole home hood hook horn host hour huge icon idea inch ' +
  'iron item jade jazz join joke jump keen kelp kept kick kind king kite knee knot lace lady lake lamb lamp land ' +
  'lane lark lava lawn leaf lens life lime line link lion list loaf loft logo loop lord luck lung mail main malt ' +
  'mane mask meal meat menu mild milk mill mint mist mode moon moss moth mule nail navy neck nest news nice node ' +
  'note oath oven pack page palm park path peak pear pine pink pipe plan plum poem pond pony pool port pull pump ' +
  'quiz raft rail rain ramp reed reef rice ring road robe rock roof room rope rose ruby sage sail salt sand seal ' +
  'seed ship silk sink snow soap sock sofa soil song soup star stem swan tail tank team tent tide tile toad tree'
).split(' ').slice(0, 256);
if (WORDS.length !== 256 || new Set(WORDS).size !== 256) throw new Error('link-wire: word list must have 256 distinct words');

// --- bytes and text (no Buffer: the worklet has none)

const enc = new TextEncoder();
const dec = new TextDecoder();
const utf8Len = (s) => enc.encode(s).length;
const HEXES = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
const toHex = (b) => { let s = ''; for (const x of b) s += HEXES[x]; return s; };
function fromHex(s) {
  const out = new Uint8Array(s.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}
const hex = (b) => (typeof b === 'string' ? b : toHex(b));
const isHex = (s, bytes) => typeof s === 'string' && s.length === bytes * 2 && /^[0-9a-f]+$/.test(s);
const normalizeCode = (text) => {
  const words = String(text ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (words.length !== CODE_WORDS || !words.every((w) => WORDS.includes(w))) return null;
  return words.join('-');
};

// --- text hygiene

// ESC sequences (CSI, OSC, DCS/APC/PM/SOS strings, two-byte escapes) and C1 CSI, then every other control char
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]PX^_][\s\S]*?(?:\x07|\x1b\\|$)|\x1b[@-Z\\-_]|\x9b[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/** One display line: no escapes or control characters, collapsed spaces, at most `max` characters. */
function cleanLine(s, max) {
  const t = String(s ?? '').replace(ESCAPES, '').replace(CONTROLS, '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
/** A device name: one clean line, 1-40 chars, else the fallback. */
const deviceName = (s, fallback = 'Device') => cleanLine(s, MAX_NAME) || fallback;

const isStr = (v, max) => typeof v === 'string' && v.length <= max;
const isInt = (v, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(v) && v >= 0 && v <= max;
const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(v);

// --- framing: one JSON object per line

/** Splits a byte stream into lines; a line longer than MAX_FRAME makes `push` return false (close the stream). */
class LineReader {
  constructor(onLine, max = MAX_FRAME) { this.buf = ''; this.onLine = onLine; this.max = max; }
  push(chunk) {
    this.buf += typeof chunk === 'string' ? chunk : dec.decode(chunk);
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (utf8Len(line) > this.max) return false;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      this.onLine(m);
    }
    return utf8Len(this.buf) <= this.max;
  }
}
/** One message as a wire line, or null when it would exceed MAX_FRAME. */
function encode(m) {
  const s = `${JSON.stringify(m)}\n`;
  return utf8Len(s) > MAX_FRAME ? null : s;
}

// --- pairing messages. v3.121: `kind: 'controller'` marks a phone pairing (both sides say it; a mismatch fails)

const KINDS = ['controller'];
/** @returns {null | { t: 'pair-hello', name: string, proof: string, secret?: undefined, kind?: string } | { t: 'pair-ok', name: string, proof: string, secret: string, kind?: string }} */
function validatePair(m) {
  if (!m || typeof m !== 'object') return null;
  const kind = KINDS.includes(m.kind) ? { kind: m.kind } : {};
  if (m.t === 'pair-hello' && isStr(m.name, 200) && typeof m.proof === 'string') return { t: 'pair-hello', name: deviceName(m.name), proof: m.proof, ...kind };
  if (m.t === 'pair-ok' && isStr(m.name, 200) && typeof m.proof === 'string' && isHex(m.secret, 32)) return { t: 'pair-ok', name: deviceName(m.name), proof: m.proof, secret: m.secret, ...kind };
  return null;
}

// --- v3.121 phone controller messages (cap 'ctl'). A controller reads a snapshot and types HQ turns, nothing else.

const CTL_STATUS = ['working', 'idle', 'approval'];
/** v3.121 the caps a phone controller and the desktop exchange in their hello: 'sess' = it reads the HQ session (sess-end). */
const CTL_CAPS = ['ctl', 'sess', 'ctl2', 'ctl3', 'push', 'attach', 'sleep', 'sess-older', 'workers-today', 'workers-closed', 'sess-close-op', 'closed-rows', 'sess-agent', 'pins', 'stop-ops', 'members', 'new-session', 'voice', 'machines'];   // 'push': the desktop accepts push-token / push-off / app-state; v3.207 'sess-older': the desktop pages a session's older messages (sess-older → sess-older-items)
const CTL_HQ_STATUS = ['queued', 'delivered', 'rejected'];
const CTL_REASONS = ['not-allowed', 'rate-limited', 'empty', 'too-large', 'not-text', 'no-hq', 'busy', 'offline', 'failed'];
const CTL_PROJECTS = 50;
const CTL_GROUP_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
const ctlGroupColor = (v) => (typeof v === 'string' ? (CTL_GROUP_COLORS.includes(v) ? v : /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '') : '');   // a preset id or a #rrggbb hex
const CTL_REPORTS = 20;
const CTL_REPORT_TEXT = 4000;
// v3.178 cap 'ctl2': project screen, live session of any project, send, approve and stop from the phone.
// v3.181 cap 'ctl3': the HQ board rows that wait on the person ("Needs you" strip on the phone). Read-only.
const CTL_BOARD = 20;
const CTL_MEMBERS = 100;
/** v3.210 one team member row for the phone's picker: id, name (<= 80) and role (<= 60, '' when none). */
const TW = require('./team-wire.js');
const PM = require('./phone-machines.js');
const AVATAR_MAX_BYTES = require('./avatar-core.js').PHOTO_MAX_BYTES;
function cleanCtlMember(r) {
  if (!r || typeof r !== 'object' || !isId(r.id) || typeof r.name !== 'string') return null;
  return { id: r.id, name: r.name.slice(0, 80), role: typeof r.role === 'string' ? r.role.slice(0, 60) : '', ...(typeof r.busy === 'boolean' ? { busy: r.busy } : {}) };   // busy: optional, old phones ignore it
}
const CTL_BOARD_STATES = ['needs-approval', 'awaiting-consent', 'blocked', 'failed', 'expired', 'lost', 'rejected'];
const CTL_BOARD_ACTIONS = ['retry', 'dismiss', 'allow', 'decline'];
const CTL_SESSIONS = 30;
const CTL_ASK_OPTIONS = 8;
const CTL_ASK_KINDS = ['permission', 'question', 'plan'];
const CTL_ACK = ['queued', 'done', 'rejected'];
const CTL_ACK_OPS = ['send', 'answer', 'stop', 'stop-task', 'stop-all', 'new-session', 'close', 'retry', 'away', 'attach', 'vpn-code', 'vpn-cancel'];
const CTL_ACK_REASONS = ['unknown-project', 'engine', 'not-running', 'busy', 'locked', 'stale', 'too-large', 'bad-attachment', 'empty', 'rate-limited', 'failed', 'not-allowed', 'not-retryable', 'has-after', 'request-gone', 'open-cap', 'read-only', 'no-brief', 'no-unlock', 'no-pin', 'no-accessibility', 'unknown-machine', 'offline', 'cancelled', 'queue-full', 'expired', 'removed', 'logged-out', 'no-report', 'not-text', 'stopped-here'];
const CTL_PROJ_ERRORS = ['unknown-project', 'engine', 'rate-limited'];
const ENGINES = ['claude', 'agy', 'commandcode', 'opencode'];

function cleanCtlProject(p) {
  if (!p || !isId(p.id) || !CTL_STATUS.includes(p.status)) return null;
  return {
    id: p.id, name: cleanLine(p.name, 60) || '?', engine: ENGINES.includes(p.engine) ? p.engine : 'claude', status: p.status,
    working: isInt(p.working, 999) ? p.working : 0, sessions: isInt(p.sessions, 999) ? p.sessions : 0,
    attention: p.attention === 'permission' || p.attention === 'done' ? p.attention : null,
    ...(isStr(p.tool, 200) && p.tool ? { tool: cleanLine(p.tool, 60) } : {}),
    ...(isStr(p.group, 200) && cleanLine(p.group, 40) ? { group: cleanLine(p.group, 40) } : {}),   // v3.183
    ...(isInt(p.pin, 999) && p.pin > 0 ? { pin: p.pin } : {}),   // cap 'pins': 1-based place in the desktop's pin order, absent = not pinned
  };
}
/** The read-only snapshot a controller gets: projects with status and session counts, and the HQ's status. */
function cleanCtlView(v) {
  if (!v || typeof v !== 'object' || !Array.isArray(v.projects) || v.projects.length > CTL_PROJECTS) return null;
  const projects = v.projects.map(cleanCtlProject);
  if (projects.some((p) => !p)) return null;
  const hq = v.hq && typeof v.hq === 'object' && CTL_STATUS.includes(v.hq.status) ? { status: v.hq.status } : null;
  const groups = (Array.isArray(v.groups) ? v.groups.slice(0, 50) : []).map((g) => ({ name: cleanLine(g?.name, 40), color: ctlGroupColor(g?.color) })).filter((g) => g.name);   // v3.183
  return { name: deviceName(v.name, 'Agent Office'), projects, hq, delivered: isInt(v.delivered, 999999) ? v.delivered : 0, ...(groups.length ? { groups } : {}) };
}
function cleanCtlReport(r) {
  if (!r || !isId(r.id) || !isInt(r.at)) return null;
  return { id: r.id, at: r.at, project: cleanLine(r.project, 60), title: cleanLine(r.title, 120),
    summary: String(r.summary ?? '').replace(ESCAPES, '').replace(CONTROLS, '').slice(0, CTL_REPORT_TEXT) };
}

/** v3.181 one board row for the phone: ids, short text, a known state and the actions the phone may offer. No paths, no report text. */
function cleanCtlBoardItem(r) {
  if (!r || !isId(r.task) || !CTL_BOARD_STATES.includes(r.state) || !isInt(r.at)) return null;
  const actions = Array.isArray(r.actions) ? [...new Set(r.actions.filter((a) => CTL_BOARD_ACTIONS.includes(a)))] : [];
  return { task: r.task, title: cleanLine(r.title, 120), project: cleanLine(r.project, 60), state: r.state,
    reason: isStr(r.reason, 200) ? cleanLine(r.reason, 40) : '', actions, at: r.at };
}

/** v3.190 bounds of the full question payload: questions per ask, options per question, text lengths. */
const CTL_ASK_QUESTIONS = 4;
const CTL_ASK_OPTION_LABEL = 120;
const CTL_ASK_OPTION_DESC = 300;
const CTL_ASK_QUESTION_TEXT = 500;
const CTL_ASK_DETAIL = 600;
const CTL_ASK_WHERE = 120;
const CTL_ANSWER_TEXT = 2000;

/** `i`: the question's or option's index in the raw ask (survives dropped empty entries); falls back to its position. */
function cleanCtlQuestion(q, pos = 0) {
  if (!q || typeof q !== 'object') return null;
  const text = cleanLine(q.q, CTL_ASK_QUESTION_TEXT);
  const options = (Array.isArray(q.options) ? q.options : []).slice(0, CTL_ASK_OPTIONS).map((o, oi) => {
    if (!o || !isId(o.key)) return null;
    const label = cleanLine(o.label, CTL_ASK_OPTION_LABEL);
    const desc = cleanLine(o.desc, CTL_ASK_OPTION_DESC);
    return label ? { key: o.key, i: isInt(o.i, CTL_ASK_OPTIONS - 1) ? o.i : oi, label, ...(desc ? { desc } : {}) } : null;
  }).filter(Boolean);
  if (!text || !options.length) return null;
  return { i: isInt(q.i, CTL_ASK_QUESTIONS - 1) ? q.i : pos, q: text, header: cleanLine(q.header, 60), multi: q.multi === true, options };
}

function cleanCtlAsk(a) {
  if (!a || typeof a !== 'object' || !isId(a.askId) || !CTL_ASK_KINDS.includes(a.kind) || !isInt(a.at)) return null;
  const options = Array.isArray(a.options)
    ? a.options.slice(0, CTL_ASK_OPTIONS).map((o) => (o && isId(o.key) ? { key: o.key, label: cleanLine(o.label, 40) } : null)).filter(Boolean) : [];
  const questions = Array.isArray(a.questions) ? a.questions.slice(0, CTL_ASK_QUESTIONS).map((q, qi) => cleanCtlQuestion(q, qi)).filter(Boolean) : [];
  return { askId: a.askId, kind: a.kind, at: a.at,
    ...(isStr(a.tool, 200) && a.tool ? { tool: cleanLine(a.tool, 60) } : {}),
    ...(isStr(a.detail, 4000) && a.detail ? { detail: cleanLine(a.detail, CTL_ASK_DETAIL) } : {}),
    ...(isStr(a.where, 400) && a.where ? { where: cleanLine(a.where, CTL_ASK_WHERE) } : {}),
    ...(options.length ? { options } : {}),
    ...(questions.length ? { questions } : {}),
    ...(a.terminal === true ? { terminal: true } : {}),   // a terminal (pty) tab's prompt: only a permission can be answered from the phone
    ...(a.allow === false ? { allow: false } : {}) };   // deny-only: the phone shows no Approve (an older phone ignores the flag; the host refuses its allow)
}

/**
 * v3.190 the host side: one open desktop ask (gui-session askOf shape) → the ctl-ask payload. Every question of an
 * AskUserQuestion goes with its header, text, options (label + description) and multiSelect; `options` stays the first
 * question's short labels for phones that predate `questions`. `redact` scrubs secrets from the command line.
 */
function buildCtlAsk(a, where = '', redact = (x) => x) {
  const qs = Array.isArray(a.questions) ? a.questions : [];
  const questions = a.kind === 'question' ? qs.slice(0, CTL_ASK_QUESTIONS).map((q, i) => ({ i, q: q.question, header: q.header, multi: q.multiSelect === true,
    options: (q.options || []).slice(0, CTL_ASK_OPTIONS).map((o, i) => ({ key: String(i), i, label: o?.label, desc: o?.description })) })) : [];
  const options = questions.length ? questions[0].options.map((o) => ({ key: o.key, label: o.label })) : [];
  return cleanCtlAsk({ askId: a.id, kind: a.kind, at: Number(a.since) || 0, tool: a.name || a.tool || '',
    detail: redact(String(a.detail || '')), where, options, questions, terminal: a.terminal === true, allow: a.allow });
}

/** v3.190 a phone's per-question selection → the `answers` map the desktop passes to t.answer ({ question text: typed Other || chosen labels joined by ", " }); null unless every question has an answer. */
function ctlAnswersOf(ask, selection) {
  const qs = Array.isArray(ask?.questions) ? ask.questions : [];
  if (!qs.length || !Array.isArray(selection)) return null;
  const answers = {};
  for (let i = 0; i < qs.length; i++) {
    if (!String(qs[i]?.question || '').trim() || !(qs[i].options || []).some((o) => o?.label)) continue;   // the phone never saw this one (cleanCtlQuestion dropped it)
    const s = selection.find((x) => x.q === i);
    if (!s) return null;
    const typed = String(s.other || '').trim();
    const picks = [...new Set(s.picks || [])].filter((k) => qs[i].options?.[k]?.label);
    const labels = (qs[i].multiSelect ? picks : picks.slice(0, 1)).map((k) => String(qs[i].options[k].label));
    const text = typed || labels.join(', ');
    if (!text) return null;
    answers[qs[i].question] = text;
  }
  return answers;
}

/** v3.190 [{ q: question index, picks: option indexes, other?: typed text }] with bounded counts and lengths, or null. */
function cleanCtlSelection(list) {
  if (!Array.isArray(list) || !list.length || list.length > CTL_ASK_QUESTIONS) return null;
  const out = [];
  for (const s of list) {
    if (!s || typeof s !== 'object' || !isInt(s.q, CTL_ASK_QUESTIONS - 1) || out.some((x) => x.q === s.q)) return null;
    const picks = s.picks ?? [];
    if (!Array.isArray(picks) || picks.length > CTL_ASK_OPTIONS || !picks.every((k) => isInt(k, CTL_ASK_OPTIONS - 1))) return null;
    const other = s.other ?? '';
    if (typeof other !== 'string' || other.length > CTL_ANSWER_TEXT) return null;
    out.push({ q: s.q, picks: [...new Set(picks)], ...(other ? { other } : {}) });
  }
  return { answers: out };
}
const WORKER_STATES = ['running', 'done', 'failed'];
function cleanWorkerList(l) {
  return (Array.isArray(l) ? l : []).filter((w) => w && WORKER_STATES.includes(w.state) && isInt(w.at)).slice(0, 40)
    .map((w) => ({ ...(typeof w.aid === 'string' && /^[a-z0-9]{1,40}$/.test(w.aid) ? { aid: w.aid } : {}), name: cleanLine(w.name, 40), desc: cleanLine(w.desc, 80), state: w.state, at: w.at }));
}
function cleanCtlSession(s) {
  if (!s || !isId(s.sid) || !isInt(s.at)) return null;
  return { sid: s.sid, title: cleanLine(s.title, 80), at: s.at, running: s.running === true && s.closed !== true, main: s.main === true, ...(s.closed === true ? { closed: true } : {}), ...(s.sleeping === true && s.running !== true ? { sleeping: true } : {}), ...(s.today === true && s.running !== true && isInt(s.workers, 999) ? { today: true, workers: s.workers, failed: isInt(s.failed, 999) ? s.failed : 0, list: cleanWorkerList(s.list), ...(s.canOpen === false ? { canOpen: false } : {}) } : {}),
    ...(s.today !== true && isInt(s.workers, 999) && s.workers > 0 ? { workers: s.workers, failed: isInt(s.failed, 999) ? s.failed : 0, list: cleanWorkerList(s.list) } : {}) };
}
function cleanCtlProj(p) {
  const base = cleanCtlProject({ ...p, sessions: 0, working: 0 });
  if (!base || !Array.isArray(p.sessions)) return null;
  const pending = Array.isArray(p.pending) ? p.pending.slice(0, CTL_ASK_OPTIONS).map(cleanCtlAsk).filter(Boolean) : [];
  return { id: base.id, name: base.name, engine: base.engine, status: base.status, attention: base.attention,
    ...(base.tool ? { tool: base.tool } : {}),
    sessions: p.sessions.slice(0, CTL_SESSIONS).map(cleanCtlSession).filter(Boolean),
    ...(pending.length ? { pending } : {}),
    ...(isInt(p.closedCount, 99999) ? { closedCount: p.closedCount } : {}) };
}

/** Phone push frames (phone → desktop, key `t`; an extra `type` key from iOS is ignored). Whitelist: push-token, push-off, app-state. null when malformed. */
function validatePush(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  switch (m.t) {
    case 'push-token':
      return typeof m.token === 'string' && /^[0-9a-fA-F]{32,200}$/.test(m.token) && (m.env === 'sandbox' || m.env === 'production') ? { t: 'push-token', token: m.token, env: m.env } : null;
    case 'push-off': return { t: 'push-off' };
    case 'app-state': return m.state === 'foreground' || m.state === 'background' ? { t: 'app-state', state: m.state } : null;
    default: return null;
  }
}

/** Every ctl-* message, validated with size limits; null when malformed. Sent only to and from a peer with cap 'ctl'. */
const ACCOUNT_STATES = ['in', 'out', 'checking', 'error'];
const validWin = (w) => w === undefined || (w && isInt(w.pct, 100) && isInt(w.left, 100) && (w.resetsAt === undefined || isInt(w.resetsAt)));
const validAccountRow = (r) => r && isId(r.id) && isStr(r.label, 64) && ACCOUNT_STATES.includes(r.state)
  && (r.engine === undefined || isId(r.engine)) && validWin(r.fiveHour) && validWin(r.week)
  && (r.limitedUntil === undefined || isInt(r.limitedUntil)) && (r.updatedAt === undefined || isInt(r.updatedAt));
const cleanWin = (w) => ({ pct: w.pct, left: w.left, ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}) });
/** Only the allow-listed fields of an account row survive (a token or e-mail added by mistake is dropped here too). */
const cleanAccountRow = (r) => ({ id: r.id, label: r.label, state: r.state, ...(r.engine ? { engine: r.engine } : {}),
  ...(r.fiveHour ? { fiveHour: cleanWin(r.fiveHour) } : {}), ...(r.week ? { week: cleanWin(r.week) } : {}),
  ...(r.limitedUntil !== undefined ? { limitedUntil: r.limitedUntil } : {}), ...(r.updatedAt !== undefined ? { updatedAt: r.updatedAt } : {}) });

// --- v3.216 Meetings (cap 'meetings', advertised by helloCaps() on darwin only; not part of CTL_CAPS)
const MEET_ID_RE = /^(?:m-\d{8}-\d{6}-[0-9a-f]{4}|p-[0-9a-f-]{36})$/;
const MEET_PHONE_ID_RE = /^p-[0-9a-f-]{36}$/;
const MEET_PAGE_BUDGET = 48 * 1024;   // encoded bytes of one meet-part frame (utf8Len of the JSON line)
const MEET_LIST_MAX = 100;
const MEET_CHUNK_MAX = 999;
const MEET_RAW_CHUNK = 32 * 1024;     // raw bytes per meet-up-data frame
const MEET_STATES = ['recording', 'paused', 'uploading', 'queued', 'transcribing', 'diarizing', 'analyzing', 'ready', 'failed'];
const MEET_SOURCES = ['mac', 'phone'];
const MEET_UP_REASONS = ['bad-request', 'forbidden', 'limit', 'too-large', 'offset', 'checksum', 'missing', 'no-meetings', 'rate-limited', 'failed'];
const isMeetId = (v) => typeof v === 'string' && MEET_ID_RE.test(v);
const isMeetPhoneId = (v) => typeof v === 'string' && MEET_PHONE_ID_RE.test(v);

/** Allow-listed fields of one meetings:list row (anything else is dropped). */
function cleanMeetRow(r) {
  if (!r || typeof r !== 'object' || !isMeetId(r.id)) return null;
  const o = { id: r.id, title: cleanLine(r.title, 200) };
  for (const k of ['createdAt', 'startedAt', 'endedAt', 'durationMs']) if (Number.isFinite(r[k]) && r[k] >= 0) o[k] = Math.floor(r[k]);
  if (MEET_SOURCES.includes(r.source)) o.source = r.source;
  o.state = MEET_STATES.includes(r.state) ? r.state : 'failed';
  if (typeof r.progress === 'number' && r.progress >= 0 && r.progress <= 1) o.progress = r.progress;
  if (typeof r.error === 'string' && r.error) o.error = cleanLine(r.error, 200);
  if (typeof r.lang === 'string') o.lang = cleanLine(r.lang, 16);
  if (typeof r.detectedLang === 'string') o.detectedLang = cleanLine(r.detectedLang, 16);
  return o;
}

/** Transcript page: whole segments from `cursor` while the frame stays within `budget` encoded bytes. */
function meetPageTranscript(mid, id, segments, cursor, budget = MEET_PAGE_BUDGET) {
  const list = Array.isArray(segments) ? segments : [];
  const start = Number.isInteger(cursor) && cursor >= 0 ? cursor : 0;
  const frame = (items, next) => ({ t: 'meet-part', id, mid, part: 'transcript', data: { segments: items }, ...(next !== undefined ? { next } : {}), last: next === undefined });
  const sizeOf = (items, next) => utf8Len(JSON.stringify(frame(items, next))) + 1;
  const base = sizeOf([], 99999999);
  const take = [];
  let used = base;
  let i = start;
  for (; i < list.length; i++) {
    const add = utf8Len(JSON.stringify(list[i])) + 1;   // + the comma
    if (take.length > 0 && used + add > budget) break;
    take.push(list[i]); used += add;
  }
  return frame(take, i < list.length ? i : undefined);
}

/**
 * Analysis page. The analysis object is flattened into entries (every scalar field once, every array element once, in key order)
 * and `cursor` is the index of the first entry of the page; arrays arrive as slices, the phone concatenates them by key.
 */
function meetPageAnalysis(mid, id, analysis, cursor, budget = MEET_PAGE_BUDGET) {
  const entries = [];
  for (const [k, v] of Object.entries(analysis && typeof analysis === 'object' ? analysis : {})) {
    if (Array.isArray(v)) { if (v.length === 0) entries.push([k, []]); else for (const el of v) entries.push([k, el, true]); } else entries.push([k, v]);
  }
  const start = Number.isInteger(cursor) && cursor >= 0 ? cursor : 0;
  const build = (n) => {
    const data = {};
    for (const [k, v, inArr] of entries.slice(start, start + n)) { if (inArr) (data[k] = data[k] || []).push(v); else data[k] = v; }
    return data;
  };
  const frame = (n) => ({ t: 'meet-part', id, mid, part: 'analysis', data: build(n), ...(start + n < entries.length ? { next: start + n } : {}), last: start + n >= entries.length });
  const cost = (e) => utf8Len(JSON.stringify(e[1])) + utf8Len(e[0]) + 6;   // value, key, quotes, colon, comma
  let used = utf8Len(JSON.stringify(frame(0))) + 16;
  let n = 0;
  while (start + n < entries.length) {
    const add = cost(entries[start + n]);
    if (n > 0 && used + add > budget) break;
    used += add; n++;
  }
  while (n > 1 && utf8Len(JSON.stringify(frame(n))) + 1 > budget) n--;   // the estimate was a little low: the exact size decides
  return frame(n);
}

function validateCtl(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  switch (m.t) {
    case 'ctl-view': {      // desktop → phone
      const view = cleanCtlView(m.view);
      return isInt(m.seq) && view ? { t: 'ctl-view', seq: m.seq, view } : null;
    }
    case 'ctl-event': {     // desktop → phone: one status change
      const e = m.event;
      if (!isInt(m.seq) || !e || typeof e !== 'object' || !(e.project === 'hq' || isId(e.project)) || !CTL_STATUS.includes(e.status) || !isInt(e.at)) return null;
      return { t: 'ctl-event', seq: m.seq, event: { project: e.project, status: e.status, at: e.at, ...(e.attention === 'permission' || e.attention === 'done' ? { attention: e.attention } : {}) } };
    }
    case 'ctl-hq':          // phone → desktop: one typed HQ turn
      return isId(m.id) && typeof m.text === 'string' && m.text.length <= MAX_COMMAND * 4 ? { t: 'ctl-hq', id: m.id, text: m.text } : null;
    case 'ctl-hq-status':   // desktop → phone
      return isId(m.id) && CTL_HQ_STATUS.includes(m.status) && (m.reason == null || CTL_REASONS.includes(m.reason))
        ? { t: 'ctl-hq-status', id: m.id, status: m.status, ...(m.reason ? { reason: m.reason } : {}), ...(m.waiting === true ? { waiting: true } : {}) } : null;
    case 'ctl-reports': {   // phone → desktop: a request (no `reports`); desktop → phone: the answer
      if (!isId(m.id)) return null;
      if (m.reports == null) return { t: 'ctl-reports', id: m.id, limit: isInt(m.limit, CTL_REPORTS) && m.limit > 0 ? m.limit : CTL_REPORTS };
      if (!Array.isArray(m.reports) || m.reports.length > CTL_REPORTS) return null;
      return { t: 'ctl-reports', id: m.id, reports: m.reports.map(cleanCtlReport).filter(Boolean) };
    }
    case 'ctl-board': {     // v3.181 cap 'ctl3': phone → desktop a request (no `items`); desktop → phone: the answer
      if (!isId(m.id)) return null;
      if (m.items == null) return { t: 'ctl-board', id: m.id, limit: isInt(m.limit, CTL_BOARD) && m.limit > 0 ? m.limit : CTL_BOARD };
      if (!Array.isArray(m.items) || m.items.length > CTL_BOARD) return null;
      return /** @type {any} */ ({ t: 'ctl-board', id: m.id, items: m.items.map(cleanCtlBoardItem).filter(Boolean), ...(m.limited === true ? { limited: true } : {}) });
    }
    case 'ctl-members': {   // v3.210 cap 'members': phone → desktop {id, project}; desktop → phone {id, project, members: [{id, name, role}]}
      if (!isId(m.id) || !isId(m.project)) return null;
      if (m.members == null) return { t: 'ctl-members', id: m.id, project: m.project };
      if (!Array.isArray(m.members) || m.members.length > CTL_MEMBERS) return null;
      return { t: 'ctl-members', id: m.id, project: m.project, members: m.members.map(cleanCtlMember).filter(Boolean) };
    }
    case 'ctl-machines':   // cap 'machines': phone → desktop {id}; desktop → phone {id, machines}
      if (!isId(m.id)) return null;
      return m.machines == null ? { t: 'ctl-machines', id: m.id } : { t: 'ctl-machines', id: m.id, machines: PM.cleanMachines(m.machines) };
    case 'ctl-machine-send':   // cap 'machines': phone → desktop, one task for a project of a linked machine
      return isId(m.id) && PM.isMachineId(m.machine) && isId(m.project) && typeof m.text === 'string' && m.text.length <= PM.MAX_TASK
        ? { t: 'ctl-machine-send', id: m.id, machine: m.machine, project: m.project, text: m.text } : null;
    case 'ctl-team': {     // cap 'team': phone → desktop {id}; desktop → phone {id, members: [{id, name, role, avatar, lastPreview, at, running}]}
      if (!isId(m.id)) return null;
      if (m.members == null) return { t: 'ctl-team', id: m.id };
      if (!Array.isArray(m.members) || m.members.length > TW.MAX_TEAM_MEMBERS) return null;
      const fit = TW.fitMembers(TW.cleanMembers(m.members));   // one frame at most: trim, then drop the tail with truncated:true
      return { t: 'ctl-team', id: m.id, members: fit.members, ...(fit.truncated ? { truncated: true } : {}) };
    }
    case 'ctl-avatar': {   // cap 'team': phone → desktop {id, hash}; desktop → phone {id, hash, data (base64 JPEG <= 40 KB)} or {id, hash, error}
      if (!isId(m.id) || typeof m.hash !== 'string' || !TW.HASH_RE.test(m.hash)) return null;
      if (m.data == null && m.error == null) return { t: 'ctl-avatar', id: m.id, hash: m.hash };
      if (m.error != null) return m.error === 'not-found' ? { t: 'ctl-avatar', id: m.id, hash: m.hash, error: 'not-found' } : null;
      return typeof m.data === 'string' && m.data.length <= Math.ceil(AVATAR_MAX_BYTES / 3) * 4 && /^[A-Za-z0-9+/]+={0,2}$/.test(m.data) ? { t: 'ctl-avatar', id: m.id, hash: m.hash, data: m.data } : null;
    }
    // --- cap 'ctl2'. The caller must drop these from a peer whose hello lacks 'ctl2'.
    case 'ctl-proj': {      // phone → desktop: request {id, project}; desktop → phone: {id, project, proj} or {id, project, error}
      if (!isId(m.id) || !isId(m.project)) return null;
      if (m.proj != null) { const proj = cleanCtlProj(m.proj); return proj ? { t: 'ctl-proj', id: m.id, project: m.project, proj, ...(isInt(m.closedCount, 99999) ? { closedCount: m.closedCount } : {}) } : null; }
      if (m.error != null) return CTL_PROJ_ERRORS.includes(m.error) ? { t: 'ctl-proj', id: m.id, project: m.project, error: m.error } : null;
      return { t: 'ctl-proj', id: m.id, project: m.project };
    }
    case 'ctl-send':        // phone → desktop
      return isId(m.id) && isId(m.project) && typeof m.text === 'string' && m.text.length <= MAX_COMMAND * 4 && (m.attachments === undefined || (Array.isArray(m.attachments) && m.attachments.length > 0 && m.attachments.length <= 3 && m.attachments.every(isId))) ? { t: 'ctl-send', id: m.id, project: m.project, text: m.text, ...(m.fresh === true ? { fresh: true } : {}), ...(isId(m.member) ? { member: m.member } : {}), ...(isId(m.sid) ? { sid: m.sid } : {}), ...(m.voice === true ? { voice: true, ...(isId(m.vturn) ? { vturn: m.vturn } : {}) } : {}), ...(m.attachments !== undefined ? { attachments: m.attachments } : {}) } : null;
    // --- cap 'attach': a phone uploads a file in frames, then a ctl-send names it by id (answered by ctl-acks with op 'attach')
    case 'meet-list': {   // phone → desktop request, or the desktop's reply (with items)
      if (!isId(m.id)) return null;
      if (m.items === undefined) return { t: 'meet-list', id: m.id };
      if (!Array.isArray(m.items)) return null;
      return { t: 'meet-list', id: m.id, items: m.items.slice(0, MEET_LIST_MAX).map(cleanMeetRow).filter(Boolean) };
    }
    case 'meet-get':
      return isId(m.id) && isMeetId(m.mid) && (m.part === 'analysis' || m.part === 'transcript') && (m.cursor === undefined || isInt(m.cursor))
        ? { t: 'meet-get', id: m.id, mid: m.mid, part: m.part, ...(m.cursor !== undefined ? { cursor: m.cursor } : {}) } : null;
    case 'meet-part':   // desktop → phone (built by meetPage*; the data is checked only for shape and size)
      return isId(m.id) && isMeetId(m.mid) && (m.part === 'analysis' || m.part === 'transcript') && m.data && typeof m.data === 'object' && typeof m.last === 'boolean' && (m.next === undefined || isInt(m.next))
        ? { t: 'meet-part', id: m.id, mid: m.mid, part: m.part, data: m.data, ...(m.next !== undefined ? { next: m.next } : {}), last: m.last } : null;
    case 'meet-changed': {
      const row = cleanMeetRow(m.row);
      return row ? { t: 'meet-changed', row } : null;
    }
    case 'meet-up-begin':
      return isId(m.id) && isMeetPhoneId(m.mid) && typeof m.title === 'string' && isInt(m.createdAt) && isInt(m.chunk) && m.chunk >= 1 && m.chunk <= MEET_CHUNK_MAX
        && isInt(m.size) && m.size >= 1 && typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(m.sha256) && m.ext === 'm4a'
        ? { t: 'meet-up-begin', id: m.id, mid: m.mid, title: cleanLine(m.title, 200), createdAt: m.createdAt, chunk: m.chunk, size: m.size, sha256: m.sha256.toLowerCase(), ext: 'm4a' } : null;
    case 'meet-up-data':
      return isMeetPhoneId(m.mid) && isInt(m.chunk) && m.chunk >= 1 && m.chunk <= MEET_CHUNK_MAX && isInt(m.off) && typeof m.data === 'string' && m.data.length >= 1 && m.data.length <= 44 * 1024 && /^[A-Za-z0-9+/]*={0,2}$/.test(m.data)
        ? { t: 'meet-up-data', mid: m.mid, chunk: m.chunk, off: m.off, data: m.data, ...(isId(m.id) ? { id: m.id } : {}) } : null;
    case 'meet-up-end':
      return isId(m.id) && isMeetPhoneId(m.mid) && isInt(m.chunk) && m.chunk >= 1 && m.chunk <= MEET_CHUNK_MAX ? { t: 'meet-up-end', id: m.id, mid: m.mid, chunk: m.chunk } : null;
    case 'meet-up-done':
      return isId(m.id) && isMeetPhoneId(m.mid) && isInt(m.chunks) && m.chunks >= 1 && m.chunks <= MEET_CHUNK_MAX && isInt(m.durationMs)
        ? { t: 'meet-up-done', id: m.id, mid: m.mid, chunks: m.chunks, durationMs: m.durationMs } : null;
    case 'meet-up-ack':   // desktop → phone: begin/end/done answers, and a refused data frame
      return typeof m.ok === 'boolean' && (m.id === undefined || isId(m.id)) && isMeetPhoneId(m.mid) && (m.reason === undefined || MEET_UP_REASONS.includes(m.reason)) && (m.have === undefined || isInt(m.have))
        ? { t: 'meet-up-ack', ...(m.id !== undefined ? { id: m.id } : {}), mid: m.mid, ...(isInt(m.chunk) ? { chunk: m.chunk } : {}), ok: m.ok, ...(m.have !== undefined ? { have: m.have } : {}), ...(m.reason ? { reason: m.reason } : {}) } : null;
    case 'ctl-attach-begin':
      return isId(m.id) && typeof m.name === 'string' && m.name.length > 0 && m.name.length <= 1024 && isInt(m.size) && typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(m.sha256)
        ? { t: 'ctl-attach-begin', id: m.id, name: m.name, size: m.size, sha256: m.sha256 } : null;
    case 'ctl-attach-chunk':
      return isId(m.id) && isInt(m.seq) && typeof m.data === 'string' && m.data.length <= 48 * 1024 ? { t: 'ctl-attach-chunk', id: m.id, seq: m.seq, data: m.data } : null;
    case 'ctl-attach-cancel':
    case 'ctl-attach-end':
      return isId(m.id) ? { t: m.t, id: m.id } : null;
    case 'ctl-ask': {       // desktop → phone: a pending approval/question
      const ask = cleanCtlAsk(m.ask);
      return isInt(m.seq) && isId(m.project) && ask ? { t: 'ctl-ask', seq: m.seq, project: m.project, ask } : null;
    }
    case 'ctl-ask-clear':   // desktop → phone: answered anywhere
      return isInt(m.seq) && isId(m.project) && isId(m.askId) ? { t: 'ctl-ask-clear', seq: m.seq, project: m.project, askId: m.askId } : null;
    case 'ctl-answer': {    // phone → desktop: exactly one of decision / option / text / answers (per-question selections)
      const a = m.answer;
      if (!isId(m.id) || !isId(m.project) || !isId(m.askId) || !a || typeof a !== 'object' || Array.isArray(a)) return null;
      const keys = Object.keys(a);
      if (keys.length !== 1) return null;
      const answer = keys[0] === 'decision' && (a.decision === 'allow' || a.decision === 'deny') ? { decision: a.decision }
        : keys[0] === 'option' && isId(a.option) ? { option: a.option }
        : keys[0] === 'text' && typeof a.text === 'string' && a.text.length <= CTL_ANSWER_TEXT ? { text: a.text }
        : keys[0] === 'answers' ? cleanCtlSelection(a.answers) : null;
      return answer ? { t: 'ctl-answer', id: m.id, project: m.project, askId: m.askId, answer } : null;
    }
    case 'ctl-stop':        // phone → desktop
      return isId(m.id) && isId(m.project) ? { t: 'ctl-stop', id: m.id, project: m.project } : null;
    case 'ctl-close':       // phone → desktop (cap 'sess-close-op'): close one non-running session; answered by a ctl-ack with op 'close'
      return isId(m.id) && isId(m.project) && isId(m.sid) ? { t: 'ctl-close', id: m.id, project: m.project, sid: m.sid } : null;
    case 'ctl-stop-task':   // phone → desktop (cap 'stop-ops'): stop ONE running session (its sid) or background worker (its id) of a project
      return isId(m.id) && isId(m.project) && isId(m.task) ? { t: 'ctl-stop-task', id: m.id, project: m.project, task: m.task } : null;
    case 'ctl-stop-all':    // phone → desktop (cap 'stop-ops'): stop everything running in ONE project
      return isId(m.id) && isId(m.project) ? { t: 'ctl-stop-all', id: m.id, project: m.project } : null;
    case 'ctl-new-session': // phone → desktop (cap 'new-session'): open a new empty session tab in ONE project, like the desktop "+"; no prompt
      return isId(m.id) && isId(m.project) ? { t: 'ctl-new-session', id: m.id, project: m.project } : null;
    case 'ctl-retry':       // phone → desktop: retry one HQ task (task = its board id)
      return isId(m.id) && typeof m.task === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(m.task) ? { t: 'ctl-retry', id: m.id, task: m.task } : null;
    case 'ctl-away':        // phone → desktop: Away mode on/off (answered by a ctl-ack with op 'away')
      return isId(m.id) && typeof m.on === 'boolean' ? { t: 'ctl-away', id: m.id, on: m.on } : null;
    case 'ctl-team-changed':   // cap 'team', desktop → phone: the team list changed (members, names, roles, avatars); ask ctl-team again
      return isInt(m.at) ? { t: 'ctl-team-changed', at: m.at } : null;
    case 'ctl-away-state':  // desktop → phone: Away mode now (on hello and on every change)
      return typeof m.on === 'boolean' && isInt(m.at) ? { t: 'ctl-away-state', on: m.on, at: m.at } : null;
    case 'ctl-vpn-code':    // phone → desktop: the one-time code (or password) for an open VPN request; answered by a ctl-ack with op 'vpn-code'
      return isId(m.id) && isId(m.req) && typeof m.code === 'string' && m.code.length >= 1 && m.code.length <= 256 ? { t: 'ctl-vpn-code', id: m.id, req: m.req, code: m.code } : null;
    case 'ctl-vpn-cancel':  // phone → desktop: cancel an open VPN request (answered by a ctl-ack with op 'vpn-cancel')
      return isId(m.id) && isId(m.req) ? { t: 'ctl-vpn-cancel', id: m.id, req: m.req } : null;
    case 'ctl-vpn-state':   // desktop → phone: the VPN requests waiting for a code now (no secrets), on hello and on every change
      return isInt(m.at) && Array.isArray(m.reqs) && m.reqs.length <= 8
        && m.reqs.every((r) => r && isId(r.id) && isStr(r.profile, 64) && (r.kind === 'code' || r.kind === 'password') && isInt(r.expiresAt))
        ? { t: 'ctl-vpn-state', at: m.at, reqs: m.reqs.map((r) => ({ id: r.id, profile: r.profile, kind: r.kind, expiresAt: r.expiresAt })) } : null;
    case 'ctl-accounts-state':   // desktop → phone (cap 'ctl2'): each account's quota, names and numbers only (src/phone-accounts.js)
      return isInt(m.at) && Array.isArray(m.accounts) && m.accounts.length <= 12 && m.accounts.every(validAccountRow)
        ? { t: 'ctl-accounts-state', at: m.at, accounts: m.accounts.map(cleanAccountRow) } : null;
    case 'ctl-voice':       // desktop → phone (cap 'voice', v3.214): the spoken reply of a ctl-send sent with voice: true
      return isId(m.project) && typeof m.say === 'string' && typeof m.text === 'string'
        ? { t: 'ctl-voice', project: m.project, say: m.say.slice(0, 1000), text: m.text.slice(0, 4000), ...(isId(m.turn) ? { turn: m.turn } : {}) } : null;
    case 'ctl-ack':         // desktop → phone: the result of ctl-send / ctl-answer / ctl-stop
      return isId(m.id) && CTL_ACK_OPS.includes(m.op) && CTL_ACK.includes(m.status) && (m.reason == null || CTL_ACK_REASONS.includes(m.reason))
        ? { t: 'ctl-ack', id: m.id, op: m.op, status: m.status, ...(m.reason ? { reason: m.reason } : {}), ...(m.waiting === true ? { waiting: true } : {}) } : null;
    default:
      return null;
  }
}

/**
 * The parts that need crypto, on an injected implementation of the Node crypto subset createHash('sha256'),
 * createHmac('sha256'), scryptSync, randomBytes and timingSafeEqual (Node's crypto, or ios/core/crypto-shim.js).
 */
function createWire(crypto) {
  /** A fresh one-time pairing code: `word-word-word-word-word`. */
  function makeCode(rand = crypto.randomBytes) {
    return [...rand(CODE_WORDS)].map((b) => WORDS[b]).join('-');
  }
  /**
   * The pairing topic and proof key from a code. scrypt makes guessing a code from the (public) DHT topic
   * cost about 2^40 slow hashes, far longer than the code's 10 minutes.
   */
  function pairSecrets(code) {
    const out = crypto.scryptSync(code, PAIR_SALT, 64, SCRYPT);
    return { topic: out.subarray(0, 32), key: out.subarray(32) };
  }
  /** Proves knowledge of the code, bound to both Noise keys of this connection (so it cannot be replayed elsewhere). */
  function pairProof(key, role, fromPub, toPub) {
    return crypto.createHmac('sha256', key).update(`${role}\n${hex(fromPub)}\n${hex(toPub)}`).digest('hex');
  }
  function proofOk(key, role, fromPub, toPub, proof) {
    if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return false;
    return crypto.timingSafeEqual(fromHex(pairProof(key, role, fromPub, toPub)), fromHex(proof));
  }
  /** The discovery topic of one pair: from the secret only the two devices hold. */
  function pairTopic(secretHex) {
    return crypto.createHash('sha256').update('agent-office/link/topic/v1\n').update(fromHex(secretHex)).digest();
  }
  return { makeCode, pairSecrets, pairProof, proofOk, pairTopic };
}

/** v3.121 The QR payload of a phone pairing: agentoffice://pair?v=1&c=<code>&n=<name>&k=<pub hex>&caps=ctl. */
function pairUrl({ code, name, pub }) {
  return `agentoffice://pair?v=1&c=${encodeURIComponent(code)}&n=${encodeURIComponent(deviceName(name))}&k=${hex(pub)}&caps=ctl`;
}
/** Parses a scanned pairing URL → { code, name, pub, caps } or null. */
function parsePairUrl(text) {
  const m = /^agentoffice:\/\/pair\?(.*)$/.exec(String(text ?? '').trim());
  if (!m || m[1].length > 600) return null;
  const q = {};
  for (const part of m[1].split('&')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try { q[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' ')); } catch { return null; }
  }
  const code = normalizeCode(q.c);
  if (q.v !== '1' || !code || !isHex(q.k, 32)) return null;
  const caps = String(q.caps || '').split(',').filter((c) => c === 'ctl');
  if (!caps.length) return null;
  return { code, name: deviceName(q.n, 'Agent Office'), pub: q.k, caps };
}

module.exports = {
  PAIR_TTL_MS, MAX_FRAME, MAX_COMMAND, MAX_NAME, CODE_WORDS, WORDS, PAIR_SALT, SCRYPT, KINDS,
  MEET_ID_RE, MEET_PHONE_ID_RE, MEET_PAGE_BUDGET, MEET_LIST_MAX, MEET_CHUNK_MAX, MEET_RAW_CHUNK, MEET_UP_REASONS, isMeetId, isMeetPhoneId, cleanMeetRow, meetPageTranscript, meetPageAnalysis,
  buildCtlAsk, ctlAnswersOf, CTL_ASK_QUESTIONS, CTL_STATUS, CTL_CAPS, CTL_SESSIONS, CTL_ASK_OPTIONS, CTL_ASK_KINDS, CTL_ACK, CTL_ACK_OPS, CTL_ACK_REASONS, CTL_PROJ_ERRORS, CTL_HQ_STATUS, CTL_REASONS, CTL_PROJECTS, CTL_REPORTS, CTL_REPORT_TEXT, CTL_BOARD, CTL_BOARD_STATES, CTL_BOARD_ACTIONS,
  ESCAPES, CONTROLS, cleanLine, deviceName, isStr, isInt, isId, hex, isHex, toHex, fromHex, utf8Len, normalizeCode,
  LineReader, encode, validatePair, validateCtl, validatePush, cleanCtlView, createWire, pairUrl, parsePairUrl,
};
