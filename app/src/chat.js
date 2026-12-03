// Chat view (contract v3.80): pure, no Electron; tested in test/chat.test.cjs.
// A Claude Code tab can be shown as a conversation instead of its terminal. Claude Code writes every session to its
// transcript (<config>/projects/<slug>/<session>.jsonl); main reads that file from the end, a little at a time, and
// turns its lines into chat items: what the person (or the app) typed, the boss's answers, one short line per tool
// call. Nothing here writes; the session keeps running in its pty, and what the person types in the chat is typed
// into that pty like any prompt. Thinking, sub-agent (sidechain) lines, meta lines and tool results' content are
// never shown: a tool result only marks its call done or failed.
const fs = require('fs');
const path = require('path');
const { storedTitle } = require('./session-title.js');

const TAIL = 512 * 1024;            // the first read of a transcript starts this far from its end
const TAIL_MAX = 16 * 1024 * 1024;  // ...and goes further back, doubling, while that window holds no message text
const STEP_MAX = 2 * 1024 * 1024;   // bytes read per call; the rest comes with the next calls
const TEXT_MAX = 20000;             // characters of one message
const DETAIL_MAX = 160;             // characters of a tool call's detail

const VS = require('./voice-say.js');
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** A tool call's short detail: the command, the file, the pattern or the description, on one line. */
function toolDetail(name, input) {
  const i = input && typeof input === 'object' ? input : {};
  const pick = ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill']
    .map((k) => i[k]).find((v) => typeof v === 'string' && v.trim());
  if (pick) return cut(oneLine(pick), DETAIL_MAX);
  if (name === 'TodoWrite' && Array.isArray(i.todos)) return `${i.todos.length}`;
  if (Array.isArray(i.questions)) return cut(oneLine(i.questions.map((q) => q?.question).filter((q) => typeof q === 'string').join(' · ')), DETAIL_MAX);
  return '';
}
/** mcp__server__tool → "server · tool"; other names as they are. */
function toolName(name) {
  const m = /^mcp__(.+?)__(.+)$/.exec(String(name || ''));
  return m ? `${m[1]} · ${m[2]}` : String(name || '?');
}

// Text Claude Code itself puts in a "user" line: a slash command (shown), its output and caveats (not shown).
const COMMAND_RE = /<command-name>([^<]*)<\/command-name>(?:[\s\S]*?<command-args>([^<]*)<\/command-args>)?/;
const HIDDEN_RE = /^\s*<(local-command-stdout|local-command-stderr|local-command-caveat|bash-stdout|bash-stderr|system-reminder)>/;

const OUTPUT_RE = /^\s*<local-command-stdout>([\s\S]*?)(?:<\/local-command-stdout>\s*)?$/;
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
/** A command's printed text without terminal colours, trailing spaces or blank lines around it. */
const plainOutput = (s) => String(s || '').replace(ANSI_RE, '').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '');
/** True (and consumes it) when `text` was already drawn from a queued_command line. */
function dupAbsorbed(list, text) { const i = list.indexOf(text); if (i < 0) return false; list.splice(i, 1); return true; }
/** One "user" text → an item, or null when it is not something to show. */
function userText(s, base) {
  const text = String(s || '');
  // v3.117 what a command printed (/model's "Set model to …", /context's table, …): the terminal shows it, so the chat does
  const out = OUTPUT_RE.exec(text);
  if (out) { const o = plainOutput(out[1]); return o.trim() ? { ...base, kind: 'output', text: cut(o, TEXT_MAX) } : null; }
  if (!text.trim() || HIDDEN_RE.test(text)) return null;
  const cmd = COMMAND_RE.exec(text);
  if (cmd) return { ...base, kind: 'command', text: cut(oneLine(`${cmd[1]} ${cmd[2] || ''}`), 200) };
  if (/^\s*<task-notification>/.test(text)) return { ...base, kind: 'note', note: 'task' };
  if (/^\[Request interrupted by user/.test(text)) return { ...base, kind: 'note', note: 'interrupted' };
  if (/^\[Image: source: /.test(text)) return null;   // the path Claude Code adds after a pasted image
  if (/^\s*<agent-message\b/.test(text) || /^Another Claude session sent a message:/.test(text)) return { ...base, kind: 'note', note: 'message' };
  // v3.170 a voice message carries the hidden [voice-mode] instruction: it is not shown; the item is marked voice
  const vm = VS.stripVoiceInstruction(text);
  return { ...base, kind: 'user', text: cut(vm.text.trim(), TEXT_MAX), ...(vm.voice ? { voice: true } : {}) };
}

/**
 * Transcript lines (JSONL text, whole lines) → chat items, in order:
 *   { kind: 'user', text, images? } | { kind: 'assistant', text } | { kind: 'error', text }
 *   | { kind: 'tool', id, name, detail, path?, agent? } | { kind: 'toolDone', id, error } | { kind: 'command', text }
 *   | { kind: 'note', note: 'compact' | 'task' | 'interrupted' | 'message' } | { kind: 'output', text } (v3.117)
 * each with key (unique per line and block) and at (ms, 0 when unknown). A bad line is skipped.
 */
function chatItems(text, { sidechain = false } = {}) {
  const out = [];
  const absorbed = [];   // texts of queued_command lines still waiting for a later user line with the same text (not drawn twice)
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    // v3.115 a sub-agent's own transcript is all sidechain lines: read them there, never in the boss's
    if (!j || typeof j !== 'object' || (j.isSidechain && !sidechain) || j.isMeta) continue;
    const at = Date.parse(j.timestamp) || 0;
    const key = String(j.uuid || `${at}-${out.length}`);
    const content = j.message?.content;
    if (j.type === 'attachment' && j.attachment?.type === 'queued_command') {
      // a prompt absorbed mid-turn is written only as this attachment, never as a user line
      const pr = j.attachment.prompt;
      const ptext = typeof pr === 'string' ? pr : Array.isArray(pr) ? pr.filter((b) => b?.type === 'text').map((b) => String(b.text || '')).join('\n') : '';
      const it = userText(ptext, { key, at });
      if (it) { out.push(it); if (it.kind === 'user') absorbed.push(it.text); }
      continue;
    }
    if (j.type === 'user') {
      if (j.isCompactSummary) { out.push({ key, at, kind: 'note', note: 'compact' }); continue; }
      if (typeof content === 'string') { const it = userText(content, { key, at }); if (it && !(it.kind === 'user' && dupAbsorbed(absorbed, it.text))) out.push(it); continue; }
      if (!Array.isArray(content)) continue;
      const texts = [];
      let images = 0;
      content.forEach((b, n) => {
        if (b?.type === 'tool_result') out.push({ key: `${key}:${n}`, at, kind: 'toolDone', id: String(b.tool_use_id || ''), error: b.is_error === true });
        else if (b?.type === 'image') images++;
        else if (b?.type === 'text') texts.push(String(b.text || ''));
      });
      if (texts.length || images) {
        const it = texts.length ? userText(texts.join('\n'), { key, at }) : { key, at, kind: 'user', text: '' };
        if (it && it.kind === 'user' && images) it.images = images;
        if (it && it.kind === 'user' && dupAbsorbed(absorbed, it.text)) continue;
        if (it) out.push(it);
      }
    } else if (j.type === 'assistant' && Array.isArray(content)) {
      absorbed.length = 0;   // a reply came: a later identical prompt is a new one
      content.forEach((b, n) => {
        const k = `${key}:${n}`;
        if (b?.type === 'text' && String(b.text || '').trim()) {
          // v3.170 the <say> block is never shown raw: it becomes `say` (the spoken lead line), the rest stays the text
          // only a closed leading block of a voice turn (the latest user line in this read carried the instruction; none seen: unknown, treated as voice)
          const lastUser = [...out].reverse().find((o) => o.kind === 'user');
          const sx = j.isApiErrorMessage || (lastUser && !lastUser.voice) ? { say: '', rest: String(b.text), found: false } : VS.extractSay(b.text);
          const body = sx.rest.trim() || sx.say;
          if (body) out.push({ key: k, at, kind: j.isApiErrorMessage ? 'error' : 'assistant', text: cut(body, TEXT_MAX), ...(sx.say && sx.rest.trim() ? { say: sx.say } : {}) });
        }
        else if (b?.type === 'tool_use') {
          // v3.109 the file a tool worked on (the chat can show it in Finder: main checks it is inside the tab's folder)
          const fp = ['file_path', 'notebook_path'].map((k2) => b.input?.[k2]).find((v) => typeof v === 'string' && v.trim() && v.length <= 4096);
          // v3.115 a call that starts a sub-agent: the chat links its row to that agent's own conversation
          const agent = AGENT_TOOLS.has(b.name) ? { agent: true } : {};
          out.push({ key: k, at, kind: 'tool', id: String(b.id || ''), name: toolName(b.name), detail: toolDetail(b.name, b.input), ...(fp ? { path: fp } : {}), ...agent });
        }
      });
    }
  }
  return out;
}

/**
 * Reads what the transcript gained since `cursor` ({ file, ino, size } from the last call, or null) →
 * { cursor, items, reset, more }. reset: the items start over (first read, another file, the file was replaced or got
 * shorter); the first read starts TAIL bytes from the end, at a line start. Only whole lines are read: a line still
 * being written comes with the next call. more: there is more to read right away (STEP_MAX was reached).
 * A missing file → { cursor: null, items: [], reset: true, more: false }.
 */
function readChat(file, cursor, fsm = fs, opts = {}) {
  let r = readChatFrom(file, cursor, fsm, opts, TAIL);
  // a first read whose window holds only tool cards (Claude Code pads a long session with attachment and api-request
  // lines, so the last TAIL bytes can be all tool calls): look further back until some text shows, up to TAIL_MAX
  for (let tail = TAIL * 2; r.reset && r.cursor && r.cursor.size > 0 && !r.items.some(hasText) && tail <= TAIL_MAX && r.start > 0; tail *= 2) {
    r = readChatFrom(file, cursor, fsm, opts, tail);
  }
  // head: where the loaded window starts (a line start); readChatOlder pages back from there
  if (r.reset && r.cursor) r.head = r.start + r.skip;
  delete r.start; delete r.skip;
  return r;
}

const OLDER_ITEMS_MAX = 200;           // v3.207 messages in one sess-older reply
const OLDER_BYTES_MAX = 256 * 1024;    // ...and about this many bytes of them
const PAGE = 1024 * 1024;               // bytes of older history per page
const PAGE_LINE_MAX = 64 * 1024 * 1024; // a single line longer than this is skipped by paging

/**
 * Older history: the whole lines in [head - PAGE, head) → { items, head, done }. `head` is a line start (what readChat
 * returned as head, or the head of the previous page); the new head is the start of the first whole line read, so pages
 * neither overlap nor leave gaps. A line longer than the page widens the window until its start is found. done: head is 0.
 * Reads only that window, never the whole file.
 */
function readChatOlder(file, head, fsm = fs, opts = {}, page = PAGE) {
  if (!Number.isInteger(head) || head <= 0) return { items: [], head: 0, done: true };
  let fd;
  try {
    fd = fsm.openSync(file, 'r');
    const size = fsm.fstatSync(fd).size;
    head = Math.min(head, size);
    for (let span = page; ; span *= 2) {
      const lo = Math.max(0, head - span);
      let buf = Buffer.alloc(head - lo);
      const n = fsm.readSync(fd, buf, 0, buf.length, lo);
      buf = buf.subarray(0, n);
      let start = 0;
      // the window's own last newline ends its last line; only an earlier one proves the first line is whole
      if (lo > 0) { const nl = buf.subarray(0, Math.max(0, buf.length - 1)).indexOf(10); if (nl < 0 && span < PAGE_LINE_MAX && lo > 0) continue; start = nl < 0 ? buf.length : nl + 1; }
      const end = buf.lastIndexOf(10) + 1;   // head is a line start: the window ends on a newline
      const items = end > start ? chatItems(buf.subarray(start, end).toString('utf8'), opts) : [];
      const newHead = lo + start;
      return { items, head: newHead, done: newHead <= 0 };
    }
  } catch { return { items: [], head, done: false }; } finally { if (fd !== undefined) try { fsm.closeSync(fd); } catch {} }
}
const hasText = (it) => it.kind === 'user' || it.kind === 'assistant';

function readChatFrom(file, cursor, fsm, opts, tailBytes) {
  let st;
  try { st = fsm.statSync(file); } catch { return { cursor: null, items: [], reset: true, more: false }; }
  const same = Boolean(cursor && cursor.file === file && cursor.ino === st.ino && Number.isFinite(cursor.size) && cursor.size >= 0 && st.size >= cursor.size);
  const from = same ? cursor.size : Math.max(0, st.size - tailBytes);
  const to = Math.min(st.size, from + STEP_MAX);
  let buf = Buffer.alloc(0);
  if (to > from) {
    let fd;
    try {
      fd = fsm.openSync(file, 'r');
      buf = Buffer.alloc(to - from);
      const n = fsm.readSync(fd, buf, 0, buf.length, from);
      buf = buf.subarray(0, n);
    } catch { buf = Buffer.alloc(0); } finally { if (fd !== undefined) try { fsm.closeSync(fd); } catch {} }
  }
  let start = 0;
  if (!same && from > 0) { const nl = buf.indexOf(10); start = nl < 0 ? buf.length : nl + 1; }   // a cut first line
  const end = buf.lastIndexOf(10) + 1;   // whole lines only
  // a line longer than STEP_MAX: skipped (its pieces are not JSON), so the reading never stalls on it
  const used = end > start ? end : to < st.size && buf.length ? buf.length : start;
  const items = end > start ? chatItems(buf.subarray(start, end).toString('utf8'), opts) : [];
  return { cursor: { file, ino: st.ino, size: from + used }, items, reset: !same, more: to < st.size, start: from, skip: start };
}

// v3.115 sub-agents in the chat. Claude Code keeps each sub-agent's conversation beside the session's transcript:
// <session>.jsonl → <session>/subagents/agent-<id>.jsonl, with agent-<id>.meta.json ({ agentType, description,
// toolUseId: the boss's Agent call, finished? }). The plugin's session file says which ones still run (workers).
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const AGENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const AGENTS_MAX = 50;              // newest first, then shown oldest first
const AGENT_QUIET_MS = 2 * 60000;   // no worker entry, not finished: running while its file changed this recently
/** The subagents/ folder of a session transcript. */
const agentsDir = (transcript) => String(transcript || '').replace(/\.jsonl$/, '') + path.sep + 'subagents';
/** A sub-agent's transcript file, or null when the id is not one Claude Code makes (no path can be built from it). */
function agentFile(transcript, agentId) {
  if (!transcript || typeof agentId !== 'string' || !AGENT_ID_RE.test(agentId)) return null;
  return path.join(agentsDir(transcript), `agent-${agentId}.jsonl`);
}
/**
 * Studio: a finished worker's own transcript. Looks the session up in the project's history folders and builds the
 * worker file only through agentFile; a missing worker file falls back to the parent session (agent: false).
 * @param {string[]} dirs @param {string} sessionId @param {string} agentId
 * @returns {{ file: string, agent: boolean } | null}
 */
function workerFile(dirs, sessionId, agentId, fsm = fs) {
  if (typeof sessionId !== 'string' || !SID_FILE_RE.test(`${sessionId}.jsonl`)) return null;
  const isFile = (f) => { try { return fsm.statSync(f).isFile(); } catch { return false; } };
  for (const dir of new Set(Array.isArray(dirs) ? dirs : [])) {
    const parent = path.join(dir, `${sessionId}.jsonl`);
    if (!isFile(parent)) continue;
    const f = agentFile(parent, agentId);
    return f && isFile(f) ? { file: f, agent: true } : { file: parent, agent: false };
  }
  return null;
}
/**
 * The session's sub-agents → [{ id, toolUseId, description, type, state: 'running' | 'done' | 'stopped', tool,
 * detail, toolCount, at }], oldest first, at most AGENTS_MAX. workers: the plugin's session workers ({ id, doneAt?,
 * tool, detail, toolCount }); one without doneAt runs. Else a finished meta is done, a file written in the last
 * AGENT_QUIET_MS runs, anything else stopped (killed with its tab, or the plugin is off).
 */
function chatAgents(transcript, workers, now = Date.now(), fsm = fs) {
  const dir = agentsDir(transcript);
  let names = [];
  try { names = fsm.readdirSync(dir).filter((n) => /^agent-[A-Za-z0-9_-]{1,64}\.jsonl$/.test(n)); } catch { return []; }
  const byId = new Map((Array.isArray(workers) ? workers : []).filter((w) => w && typeof w.id === 'string').map((w) => [w.id, w]));
  const out = [];
  for (const n of names) {
    const id = n.slice(6, -6);
    const file = path.join(dir, n);
    let st;
    try { st = fsm.statSync(file); } catch { continue; }
    let meta = {};
    try { meta = JSON.parse(fsm.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) || {}; } catch {}
    const w = byId.get(id);
    const state = w && w.doneAt === undefined ? 'running' : w || meta.finished === true ? 'done' : now - st.mtimeMs < AGENT_QUIET_MS ? 'running' : 'stopped';
    out.push({
      id,
      toolUseId: typeof meta.toolUseId === 'string' ? meta.toolUseId : '',
      description: cut(oneLine(meta.description || w?.description || ''), DETAIL_MAX),
      type: cut(oneLine(meta.agentType || w?.type || ''), 60),
      state,
      tool: state === 'running' && typeof w?.tool === 'string' ? toolName(w.tool) : '',
      detail: state === 'running' && typeof w?.detail === 'string' ? cut(oneLine(w.detail), DETAIL_MAX) : '',
      toolCount: Number.isInteger(w?.toolCount) ? w.toolCount : 0,
      at: Number.isFinite(w?.spawnAt) ? w.spawnAt : Math.round(st.birthtimeMs || st.mtimeMs),
    });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, AGENTS_MAX).reverse();
}

// v3.118 /resume in the chat: the sessions of the tab's project folder, newest first, the way Claude Code's picker shows
// them: the name given with /rename, else Claude Code's own title, else the first thing the person wrote.
const SESSIONS_MAX = 50;
const SESSION_PEEK = 64 * 1024;   // bytes read at each end of a transcript for its title and first prompt
const SID_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}\.jsonl$/;
/** Bytes [from, from + n) of a file (empty when it cannot be read). */
function peekBuf(fsm, file, from, n) {
  let fd;
  try {
    fd = fsm.openSync(file, 'r');
    const buf = Buffer.alloc(n);
    return buf.subarray(0, fsm.readSync(fd, buf, 0, n, from));
  } catch { return Buffer.alloc(0); } finally { if (fd !== undefined) try { fsm.closeSync(fd); } catch {} }
}
/** Bytes [from, from + n) of a file as text ('' when it cannot be read). */
function peek(fsm, file, from, n) {
  let fd;
  try {
    fd = fsm.openSync(file, 'r');
    const buf = Buffer.alloc(n);
    return buf.subarray(0, fsm.readSync(fd, buf, 0, n, from)).toString('utf8');
  } catch { return ''; } finally { if (fd !== undefined) try { fsm.closeSync(fd); } catch {} }
}
const NAMES_SCAN_MAX = 8 * 1024 * 1024;   // bytes appended since the last look that sessionNames still reads in full
const NAMES_CHUNK = 256 * 1024;
/** The last custom-title and ai-title in some transcript text (lines that name neither are not parsed). */
function namesIn(text, into) {
  for (const line of text.split('\n')) {
    if (!line.includes('-title"')) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (j?.type === 'custom-title' && typeof j.customTitle === 'string') into.custom = j.customTitle;
    else if (j?.type === 'ai-title' && typeof j.aiTitle === 'string') into.ai = j.aiTitle;
  }
  return into;
}
/**
 * v3.120 a transcript's names (the last /rename, Claude Code's last title) remembered across reads → { end, custom, ai }:
 * `end` is the offset after the last whole line read. With `prev` (the answer of an earlier call on the same file, the
 * file not shorter) only the lines appended since prev.end are read, up to NAMES_SCAN_MAX, so a rename that has scrolled
 * out of both 64 KB windows of sessionInfo is kept. The first look (or a jump past NAMES_SCAN_MAX, or a shorter file)
 * reads the two windows only: a rename in the middle of a long transcript that was never seen growing is not found.
 * @param {string} file @param {number} size @param {{ end: number, custom: string, ai: string } | null | undefined} [prev]
 */
function sessionNames(file, size, prev, fsm = fs) {
  const ok = prev && Number.isInteger(prev.end) && prev.end >= 0 && prev.end <= size && size - prev.end <= NAMES_SCAN_MAX;
  const kept = prev && Number.isInteger(prev.end) && prev.end <= size;
  const out = { end: 0, custom: kept && typeof prev.custom === 'string' ? prev.custom : '', ai: kept && typeof prev.ai === 'string' ? prev.ai : '' };
  /** Reads [from, to) and scans its whole lines; out.end moves past the last one. */
  const scan = (/** @type {number} */ from, /** @type {number} */ to) => {
    let rest = Buffer.alloc(0);
    let lineStart = from;
    for (let at = from; at < to; at += NAMES_CHUNK) {
      const buf = Buffer.concat([rest, peekBuf(fsm, file, at, Math.min(NAMES_CHUNK, to - at))]);
      const cut = buf.lastIndexOf(0x0a);
      if (cut < 0) { rest = buf; continue; }
      namesIn(buf.subarray(0, cut).toString('utf8'), out);
      lineStart += cut + 1;
      out.end = lineStart;
      rest = buf.subarray(cut + 1);
    }
  };
  if (ok) { out.end = prev.end; scan(prev.end, size); return out; }
  // the first look (or too much appended): the head window, then the tail window
  const fresh = { end: 0, custom: '', ai: '' };
  namesIn(peekBuf(fsm, file, 0, Math.min(size, SESSION_PEEK)).toString('utf8'), fresh);
  const from = Math.max(0, size - SESSION_PEEK);
  const known = { custom: out.custom, ai: out.ai };   // what an earlier look saw (newer than the head window)
  out.custom = '';
  out.ai = '';
  scan(from, size);
  out.custom = out.custom || known.custom || fresh.custom;
  out.ai = out.ai || known.ai || fresh.ai;
  return out;
}
/**
 * One transcript's title, first prompt and branch from its two ends → { title, prompt, branch }. names (sessionNames):
 * the remembered names, which win over what the two windows show.
 */
function sessionInfo(file, size, fsm = fs, names = null) {
  const head = peek(fsm, file, 0, Math.min(size, SESSION_PEEK));
  const tail = size > SESSION_PEEK ? peek(fsm, file, size - SESSION_PEEK, SESSION_PEEK) : '';
  let custom = '';
  let ai = '';
  let prompt = '';
  let branch = '';
  let entry = '';
  let side = false;
  for (const text of [head, tail]) {
    for (const line of text.split('\n')) {
      if (!line.includes('"type"')) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      if (j?.type === 'custom-title' && typeof j.customTitle === 'string') custom = j.customTitle;
      else if (j?.type === 'ai-title' && typeof j.aiTitle === 'string') ai = j.aiTitle;
      if (typeof j?.gitBranch === 'string' && j.gitBranch) branch = j.gitBranch;
      if (!entry && j?.type === 'user' && typeof j.entrypoint === 'string') { entry = j.entrypoint; side = j.isSidechain === true; }
      if (!prompt && j?.type === 'user' && !j.isMeta && !j.isSidechain) {
        const c = j.message?.content;
        const it = userText(typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '', {});
        if (it?.kind === 'user' && it.text) prompt = it.text;
      }
    }
  }
  if (names) { custom = names.custom || custom; ai = names.ai || ai; }
  // headless: not typed in a terminal (entrypoint sdk-*: `claude -p`, the Agent SDK, scripts) or a sidechain transcript
  return { title: cut(stripHeading(oneLine(custom || ai)), 120), prompt: cut(stripHeading(oneLine(storedTitle(prompt))), 200), branch: cut(oneLine(branch), 80), headless: side || /^sdk/.test(entry) };
}
/** A prompt that starts as a markdown heading ("# Script options ...") shows without the leading # markers. */
function stripHeading(/** @type {string} */ t) { return String(t || '').replace(/^\s*#{1,6}\s+/, ''); }
/**
 * The sessions in Claude Code's folders of one project folder → [{ id, title, prompt, branch, at, size }], newest first,
 * at most SESSIONS_MAX; `exclude` (ids: the sessions running tabs are in) and sessions with nothing the person wrote
 * are left out.
 */
/** @param {string[]} dirs @param {{ exclude?: string | Iterable<string>, fsm?: any }} [opts] */
function sessionList(dirs, { exclude = [], fsm = fs } = {}) {
  const skip = new Set(typeof exclude === 'string' ? [exclude] : exclude);
  const files = [];
  for (const dir of new Set(Array.isArray(dirs) ? dirs : [])) {
    let names = [];
    try { names = fsm.readdirSync(dir).filter((n) => SID_FILE_RE.test(n)); } catch { continue; }
    for (const n of names) {
      const id = n.slice(0, -6);
      if (skip.has(id) || files.some((f) => f.id === id)) continue;
      try { const st = fsm.statSync(path.join(dir, n)); if (st.isFile() && st.size > 0) files.push({ id, file: path.join(dir, n), at: Math.round(st.mtimeMs), size: st.size }); } catch {}
    }
  }
  const out = [];
  for (const f of files.sort((a, b) => b.at - a.at)) {
    if (out.length >= SESSIONS_MAX) break;
    const info = sessionInfo(f.file, f.size, fsm);
    if (!info.prompt && !info.title) continue;
    out.push({ id: f.id, ...info, at: f.at, size: f.size });
  }
  return out;
}

// v3.109 images pasted into the chat input: the types Claude takes, at most IMAGES_MAX of at most IMAGE_MAX characters
// of base64 each (the API counts its 5 MB on that text; the renderer scales a bigger image down before it comes here)
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const IMAGES_MAX = 5;
const IMAGE_MAX = 5 * 1024 * 1024;
/**
 * The images of a chat message, checked: [{ type, data (base64) }] → { images: [{ type, data, ext }] } | { error:
 * 'too-many-images' | 'image-type' | 'image-size' }. Not an array (or empty): no images.
 */
function cleanImages(list) {
  if (!Array.isArray(list) || !list.length) return { images: [] };
  if (list.length > IMAGES_MAX) return { error: 'too-many-images' };
  const images = [];
  for (const it of list) {
    const type = typeof it?.type === 'string' ? it.type.toLowerCase() : '';
    if (!IMAGE_TYPES[type]) return { error: 'image-type' };
    const data = typeof it.data === 'string' ? it.data : '';
    if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: 'image-type' };
    if (data.length > IMAGE_MAX) return { error: 'image-size' };
    images.push({ type, data, ext: IMAGE_TYPES[type] });
  }
  return { images };
}

/** Why a message typed in the chat can't go to the tab now → a reason, or null (it can). */
function sendRefused({ text, running, locked, draft, permission }) {
  if (!String(text || '').trim()) return 'empty';
  if (String(text).length > TEXT_MAX) return 'too-long';
  if (locked) return 'locked';
  if (!running) return 'not-running';
  if (permission) return 'permission';   // a typed text would answer Claude Code's approval menu
  if (draft) return 'draft';             // the terminal's input box holds something typed there
  return null;
}

// Keys a chat-view menu button may type into the tab (src/tui-menu.mjs reads the menu): an option's number, Esc, the
// arrows that move between AskUserQuestion's tabs, Enter, and the text of a "Type something" answer.
const MENU_KEYS = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '\x1b', '\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D', '\r']);   // ↑ ↓: a dialog without numbers
const MENU_TEXT_MAX = 2000;
/** The steps of a menu answer → the strings to write, one by one; null when any step is not allowed. */
function menuKeys(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 8) return null;
  const out = [];
  for (const s of steps) {
    if (typeof s === 'string' && MENU_KEYS.has(s)) out.push(s);
    else if (s && typeof s === 'object' && typeof s.text === 'string') {
      // typed text: one line, no control characters (an Esc or a CR in it would act on the menu)
      // eslint-disable-next-line no-control-regex
      const text = s.text.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
      if (!text || text.length > MENU_TEXT_MAX) return null;
      out.push(text);
    } else return null;
  }
  return out;
}

/** The last assistant text of a transcript file (its tail), or '' (v3.83 amendment: a task's fallback report). */
function lastAnswer(file, fsm = fs) {
  const items = readChat(file, null, fsm).items;
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'assistant' && String(items[i].text || '').trim()) return items[i].text;
  return '';
}

// v3.100 what a paired device allowed to read sessions gets: tool rows carry the tool's NAME only. The detail line (a
// command, a path, a prompt) would need a second opt-in on the owning machine, which is not built: keep this off.
const LINK_TOOL_DETAIL = false;
// Blocks Claude Code writes into a user message that must never cross the link, wherever they sit in the message
// (HIDDEN_RE only looks at the start). An unclosed block (the text was cut) runs to the end.
const LINK_HIDDEN_RE = /<(bash-input|bash-stdout|bash-stderr|local-command-stdout|local-command-stderr|local-command-caveat|ide_selection|ide_opened_file|system-reminder|command-args)>[\s\S]*?(?:<\/\1>|$)|^[ \t]*\[Image: source: .*$/gm;
/** A user text for the link: hidden blocks and pasted-image path lines removed. */
const linkUserText = (s) => String(s || '').replace(LINK_HIDDEN_RE, '').replace(/\n{3,}/g, '\n\n');
/**
 * Chat items → the items that may cross the device link (contract v3.100): user / assistant / error / command text and
 * notes, every text through `redact` (HQ.redact: best effort), a tool row with its name only, a tool's done/failed flag.
 * Never: images (not even their count), thinking, tool input or results (chatItems reads none of the last three).
 */
function linkItems(items, { redact = (s) => require('./hq.js').redact(s), toolDetail = LINK_TOOL_DETAIL } = {}) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const base = { key: String(it.key || ''), at: Number.isInteger(it.at) && it.at > 0 ? it.at : 0, kind: it.kind };
    if (it.kind === 'user' || it.kind === 'assistant' || it.kind === 'error' || it.kind === 'command') {
      const text = redact(it.kind === 'user' ? linkUserText(it.text) : String(it.text || ''));
      if (text.trim()) out.push({ ...base, text });   // a message that was only images is not sent
    } else if (it.kind === 'tool') {
      const detail = toolDetail === true && it.detail ? redact(String(it.detail)) : '';
      out.push({ ...base, id: String(it.id || ''), name: redact(String(it.name || '')), ...(detail ? { detail } : {}) });
    } else if (it.kind === 'toolDone') out.push({ ...base, id: String(it.id || ''), error: it.error === true });
    else if (it.kind === 'note') out.push({ ...base, note: it.note });
  }
  return out;
}

/**
 * v3.156 is a cached transcript still the tab's? It must be for the same session AND the same account folder: a
 * backup-account switch resumes the same session id on another account, whose transcript is a new file while the old
 * account's copy stays on disk (and stops growing).
 * @param {{ sid?: string, file?: string, configDir?: string | null } | null | undefined} known
 * @param {{ sid: string, configDir?: string | null, exists?: (f: string) => boolean }} now
 */
function chatFileCurrent(known, { sid, configDir = null, exists = (f) => fs.existsSync(f) }) {
  if (!known || !known.file || known.sid !== sid) return false;
  if ((known.configDir || '') !== (configDir || '')) return false;
  return Boolean(exists(known.file));
}

/**
 * v3.207 What a phone gets when it asks for older messages (link op sess-older): { items (link items), head, done }.
 * Without `head` this is the first request: the window readChat loads is read again, the part of it before the phone's
 * oldest key `before` (what its backfill left out) is returned, and `head` is where that window starts. With `head` it is
 * one readChatOlder page. A page without messages moves on to the next one (up to a few) so a tap always shows something.
 * @param {string} file
 * @param {{ head?: number, before?: string }} [req]
 */
function linkOlder(file, req = {}, fsm = fs, opts = {}, page = PAGE) {
  const { head, before } = req;
  const max = opts.maxItems || OLDER_ITEMS_MAX;
  const maxBytes = opts.maxBytes || OLDER_BYTES_MAX;
  const fits = (items) => items.length <= max && JSON.stringify(items).length <= maxBytes;
  let h = head;
  let out = [];
  if (!Number.isInteger(h)) {
    let cursor = null;
    let items = [];
    h = undefined;
    for (let n = 0; n < 8; n++) {
      const x = readChat(file, cursor, fsm, opts);
      if (x.reset) items = [];
      if (x.head !== undefined && h === undefined) h = x.head;
      cursor = x.cursor;
      items.push(...x.items);
      if (!x.more) break;
    }
    const at = before ? items.findIndex((it) => it.key === before) : -1;
    out = linkItems(at > 0 ? items.slice(0, at) : []);
    h = Number.isInteger(h) ? h : 0;
    if (!fits(out)) {
      // too much for one reply: keep the newest part. head 0 with done false tells the phone to ask again from its (new) oldest item
      while (out.length > 1 && !fits(out)) out = out.slice(Math.ceil(out.length / 2));
      return { items: out, head: 0, done: false };
    }
  }
  let done = h <= 0;
  for (let n = 0; !out.length && !done && n < 6; n++) {
    let pg = page;
    let o = readChatOlder(file, h, fsm, opts, pg);
    let li = linkItems(o.items);
    // a page with too many messages is read again smaller (the newest part of it): the head still continues with no gap
    while (!fits(li) && pg > 16 * 1024) { pg = Math.floor(pg / 2); o = readChatOlder(file, h, fsm, opts, pg); li = linkItems(o.items); }
    out = li; h = o.head; done = o.done;
  }
  return { items: out, head: h, done };
}

module.exports = { linkOlder, chatFileCurrent, stripHeading, sessionList, sessionInfo, sessionNames, AGENT_TOOLS, agentFile, workerFile, chatAgents, IMAGES_MAX, IMAGE_MAX, cleanImages, TAIL, TAIL_MAX, PAGE, STEP_MAX, readChatOlder, TEXT_MAX, LINK_TOOL_DETAIL, linkItems, chatItems, readChat, lastAnswer, toolDetail, toolName, sendRefused, menuKeys };
