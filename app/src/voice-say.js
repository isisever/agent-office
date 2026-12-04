// Voice conversation, text side (pure, no Electron; tested with node --test app/test/voice-say.test.cjs).
// The [voice-mode] instruction added to a voice turn, the <say> extractor, the fallback summary and the display strip.
'use strict';

const SAY_MAX = 350;

/** The instruction appended to every voice-originated message (design voice-conversation.md section 6, spike S4 v3 + "sen"). */
const VOICE_INSTRUCTION = `[voice-mode] The person is talking to you by voice. The app reads aloud only the <say> part of your reply; the rest stays in the chat as text.
- Begin every reply with exactly one <say>...</say> block, then put any detail after it as normal text. Never write a second <say>.
- Inside <say>: at most 2 short sentences and about 30 words, in the language the person used. Plain everyday words, as you would say them to a non-technical colleague: no code, commands, file or folder names, paths, URLs, version numbers, markdown, and no technical words such as agent, build, branch, commit, deploy or repo, even if the person used them (say "the team", "the check", "the live site" instead).
- In Turkish always address the person informally with "sen", never "siz".
- Questions and chit-chat: answer directly in <say>; ask for no confirmation.
- A request that would start work (handing work to the team, changing files, running commands): do not start yet. This overrides the rule against ending a turn with a question. <say> is exactly two sentences: what you understood, then "Başlayayım mı?" / "Shall I start?". Wait for the answer.
- A request that would release, ship, deploy, publish, or delete, remove or erase anything (even if you would look first): the second sentence is never "Shall I start?" but always 'Bunun için net bir "evet" demen gerekiyor.' / 'I need a clear "yes" to go ahead.' Only an explicit "evet" / "yes" counts; anything else means do not do it.
- If you do not know something, say so plainly in <say>.`;

/** Hidden tail of a voice message in the transcript: from the marker to the end. */
const INSTRUCTION_RE = /\n*\[voice-mode\] The person is talking to you by voice\.[\s\S]*$/;

/** The text sent to Claude for a voice turn: the person's words, then the instruction. */
function withVoiceInstruction(body) {
  const t = String(body ?? '').trim();
  return t ? `${t}\n\n${VOICE_INSTRUCTION}` : t;
}

/** A user message from the transcript without the instruction; `voice` says it had one. */
function stripVoiceInstruction(text) {
  const s = String(text ?? '');
  return INSTRUCTION_RE.test(s) ? { text: s.replace(INSTRUCTION_RE, '').trim(), voice: true } : { text: s, voice: false };
}

/** Stray say tags anywhere else are dropped (their inner text stays), so neither the chat nor the speech shows raw tags. */
const stripStray = (x) => x.replace(/<\/?say>/gi, '');
const LEADING_RE = /^\s*<say>([\s\S]*?)<\/say>/i;   // only a closed block at the very start of the reply

/**
 * Splits a voice reply: `say` is the text of a closed <say> block at the very start ('' when none), `rest` is the reply
 * without it. Anything else (a tag mentioned later in the text, an unclosed block) is normal text and is never touched.
 * @returns {{ say: string, rest: string, found: boolean }}
 */
function extractSay(text) {
  const s = String(text ?? '');
  const m = LEADING_RE.exec(s);
  if (!m) return { say: '', rest: stripStray(s), found: false };
  const say = String(m[1]).replace(/\s+/g, ' ').trim();
  const rest = stripStray(s.slice(m[0].length)).replace(/^\s+/, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  return { say, rest, found: true };
}

/** Plain speakable text: no code, links, paths or markdown. */
function plainSpeech(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s)]+/gi, ' ')
    .replace(/(?:^|\s)(?:~|\.{0,2})?(?:\/[\w.@-]+){2,}\/?/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** At most `max` characters, cut at the last sentence end, else the last space, with an ellipsis only in the latter cases. */
function capSpeech(s, max = SAY_MAX) {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  if (stop > max * 0.4) return head.slice(0, stop + 1);
  const sp = head.lastIndexOf(' ');
  return `${head.slice(0, sp > 0 ? sp : max - 1).replace(/[\s,;:]+$/, '')}…`;
}

/** The first two sentences of a reply that came without <say>, plain and capped. */
function fallbackSummary(text) {
  const plain = plainSpeech(text);
  if (!plain) return '';
  const sentences = plain.match(/[^.!?…]+(?:[.!?…]+|$)/g) || [plain];
  return capSpeech(sentences.slice(0, 2).map((x) => x.trim()).filter(Boolean).join(' '));
}

/** What to speak for a final reply: the <say> block, else the fallback summary. */
function speechFor(text) {
  const { say, found } = extractSay(text);
  const spoken = found && plainSpeech(say) ? capSpeech(plainSpeech(say)) : fallbackSummary(extractSay(text).rest);
  return { text: spoken, fromSay: found && Boolean(plainSpeech(say)) };
}

/** The turn-final `voice:reply` payload: what to speak (`say`) and the reply to show (`text`, tags removed). */
function replyPayload(chatId, text) {
  const { rest } = extractSay(text);
  return { chatId: String(chatId), say: speechFor(text).text, text: rest };
}

/** The payload for a voice turn that ended without a reply to speak (error, Stop, process exit): the renderer goes back to listening or idle. */
function errorReplyPayload(chatId) {
  return { chatId: String(chatId), say: '', text: '', error: true };
}

/**
 * Per-chat FIFO of the turns sent and not yet answered, each marked voice or not. A result settles the oldest turn, so the
 * voice mark belongs to the turn and not to the chat.
 */
/** The text of a stream `user` message (a string, or the text blocks of its content). */
function userText(m) {
  const c = m && m.message && m.message.content;
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.map((b) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('') : '';
}

function createTurnQueue() {
  const ORPHAN_MIN_MS = 1500;   // a turn younger than this is not an orphan of an idle that came with it
  const STALE_MS = 10000;   // how long after a Stop the aborted turn's own late `result` is still expected
  const stale = new Map();  // chat id -> when a Stop released a turn whose `result` may still arrive (that result must not settle a newer turn)
  const q = new Map();   // chat id -> [{ voice, sink }] (voice = a spoken turn; sink = the phone's ctl-voice sender, null for the desktop orb)
  const NOTICE_TTL_MS = 120000;   // an unprompted-turn mark that no result consumed in this time is dropped, never swallowing a real reply for good
  const running = new Set();   // chat ids with a turn in flight (one of ours was sent, or an unprompted one began)
  const unprompted = new Map();   // chat id -> timestamps of unprompted turns (a task notification began them) that still owe a `result`
  const during = new Map();   // chat id -> notices that arrived while a turn of ours ran: they may run as their own turn once ours ends
  const pruneNotes = (k, now = Date.now()) => { const l = (unprompted.get(k) || []).filter((t) => now - t < NOTICE_TTL_MS); if (l.length) unprompted.set(k, l); else unprompted.delete(k); return l.length; };
  /** True for a message that begins a turn nobody typed: a main-session task notification (a sub-agent's own, or a still-running status, starts none). */
  const isNotice = (m) => {
    if (!m) return false;
    if (m.type === 'system' && m.subtype === 'task_notification') return !m.owned_by_subagent && !['running', 'started', 'pending', 'progress'].includes(m.status);
    return m.type === 'user' && !m.parent_tool_use_id && /^\s*<task-notification>/.test(userText(m));
  };
  const dropped = new Map();   // chat id -> the last say-less result dropped as a notification turn's while a reply was held: the best reply for a later queued turn if idle comes without another result
  const held = new Map();   // chat id -> the result swallowed as unprompted while a voice turn of ours was still waiting
  /** Take the oldest turn off the chat's queue; notices that came during it now run as turns of their own. */
  const popHead = (k) => {
    const list = q.get(k);
    const e = list.shift();
    if (!list.length) { q.delete(k); running.delete(k); }
    const late = during.get(k) || [];
    if (late.length) { during.delete(k); running.add(k); unprompted.set(k, [...(unprompted.get(k) || []), ...late.map(() => Date.now())]); }
    return e;
  };
  const out = (k, e, payload) => ({ payload, sink: e.sink });
  /** Settle the head turn with the held reply: the head is popped whenever a reply is held (even a turn abandoned meanwhile), the reply is delivered only if the turn is still voice. */
  const releaseHeld = (k) => { const m = held.get(k); held.delete(k); return releaseHeldWith(k, m); };
  const releaseHeldWith = (k, m, leftover = false) => {
    const head = (q.get(k) || [])[0];
    if (!head || (!m && !leftover)) return null;
    popHead(k);
    if (!head.voice) return null;
    return out(k, head, m && m.is_error !== true && typeof m.result === 'string' ? replyPayload(k, m.result) : errorReplyPayload(k));
  };
  return {
    push(id, voice, sink) { const k = String(id); running.add(k); if (!q.has(k)) q.set(k, []); q.get(k).push({ voice: voice === true, sink: typeof sink === 'function' ? sink : null, at: Date.now() }); },
    /** A result arrived: { payload, sink } when it settles a voice turn, else null. */
    settleTurn(id, m) {
      const k = String(id);
      const sayOf = (r) => Boolean(extractSay(typeof r?.result === 'string' ? r.result : '').found);
      let before = null;   // the held reply released to its own turn when this result belongs to a later one
      if (held.has(k)) {
        if (!sayOf(m) && pruneNotes(k)) {   // a notification turn is owed: this is its result, the held voice reply stays held (idle flushes it)
          const l = unprompted.get(k); l.shift(); if (!l.length) unprompted.delete(k);
          dropped.set(k, m);
          return null;
        }
        if ((q.get(k) || []).length > 1) before = releaseHeld(k);   // a later turn (typed, or a new voice turn after the phone gave up) is queued: the held reply was the head's, this result is the next turn's
        else if (sayOf(m)) held.delete(k);   // the voice turn's own <say> reply wins over the held notification result
        else return null;   // nothing else is queued and no notice is owed: swallowed, idle flushes the held reply
      }
      const done = (settle) => { if (before && settle) { settle.before = before; return settle; } return settle || before; };
      // the result of an unprompted turn (a task notification began it while nothing of ours ran): it answers no message of ours
      const head = (q.get(k) || [])[0];
      const ours = Boolean(head && head.voice && sayOf(m));   // a <say> reply answers our voice message
      if (ours) unprompted.delete(k);
      else if (pruneNotes(k)) { const l = unprompted.get(k); l.shift(); if (!l.length) unprompted.delete(k); const l0 = q.get(k); if (!l0 || !l0.length) running.delete(k); else if (head && head.voice) held.set(k, m); return done(null); }   // a say-less reply swallowed as an unprompted turn's result is kept: flushHeld speaks it if no other result follows
      else if (head && head.voice && (during.get(k) || []).length) {   // a notice arrived during our voice turn and this say-less result may be either: hold it, the notice now owes its own result
        unprompted.set(k, [...(unprompted.get(k) || []), ...during.get(k).map(() => Date.now())]); during.delete(k);
        held.set(k, m);
        return done(null);
      }
      const at = stale.get(k);
      if (at !== undefined) {
        stale.delete(k);
        if (Date.now() - at < STALE_MS) return done(null);   // the late result of a turn Stop already released: it settles nothing
      }
      const list = q.get(k);
      if (!list || !list.length) return done(null);
      const e = popHead(k);
      if (!e.voice) return done(null);
      return done(out(k, e, m && m.is_error !== true && typeof m.result === 'string' ? replyPayload(k, m.result) : errorReplyPayload(k)));
    },
    /** The swallowed result was in fact the reply of our voice turn (a model that left out <say> while a background-agent notice was pending): settle with it. Only noteMessage calls this, when the chat goes idle with nothing else after the result. */
    flushHeld(id) {
      const k = String(id);
      if (!held.has(k)) { dropped.delete(k); return null; }
      let settle = releaseHeld(k);
      // idle: the CLI has nothing more to say, so turns still queued behind the held reply will get no result of their own
      while ((q.get(k) || []).length) {
        const d = dropped.get(k); dropped.delete(k);
        const next = releaseHeldWith(k, d, true);
        if (next) { if (settle) next.before = settle; settle = next; }
      }
      dropped.delete(k);
      return settle;
    },
    pending(id) { return (q.get(String(id)) || []).length; },
    /** Every stream message of the chat: a task notification that begins a turn while none of ours runs makes the next `result` unprompted. */
    noteMessage(id, m) {
      const k = String(id);
      const idle = Boolean(m && m.type === 'system' && m.subtype === 'session_state_changed' && m.state === 'idle');
      if (idle) {   // the turn went idle: a held say-less result with our voice turn still queued was its reply
        let flushed = this.flushHeld(k);
        // idle = the CLI has nothing left to run: a turn still pending was absorbed into another one or abandoned and will
        // never get a result of its own. Settle it (an error for a voice turn) so no later reply lands on the wrong turn.
        // A turn typed a moment ago is spared: an idle that was already on its way must not take it.
        const orphans = (q.get(k) || []).filter((e) => Date.now() - (e.at || 0) >= ORPHAN_MIN_MS);
        if (orphans.length) {
          q.set(k, (q.get(k) || []).filter((e) => !orphans.includes(e)));
          if (!q.get(k).length) q.delete(k);
          for (const e of orphans) if (e.voice) { const o = out(k, e, errorReplyPayload(k)); if (flushed) o.before = flushed; flushed = o; }
        }
        unprompted.delete(k); during.delete(k); if (!q.has(k)) running.delete(k);
        return flushed;
      }
      if (m && m.type === 'user' && !m.parent_tool_use_id && !isNotice(m) && userText(m).trim()) held.delete(k);   // only a real new user turn drops the held reply; notices, notification turns' work and bookkeeping messages keep it
      if (!isNotice(m)) return null;
      if (running.has(k)) { if (q.has(k) && !(during.get(k) || []).length && !unprompted.has(k)) during.set(k, [Date.now()]); return null; }   // one mark per burst: the two shapes of one notice must not count twice
      running.add(k);
      unprompted.set(k, [Date.now()]);
      return null;
    },
    /** The think-timeout gave up on the oldest desktop (sink-less) voice turn: its late result is consumed silently, queued marks stay. */
    abandonVoice(id) {
      const e = (q.get(String(id)) || []).find((x) => x.voice && !x.sink);
      if (e) e.voice = false;
      return Boolean(e);
    },
    /** Every pending turn ended without a result (Stop, process exit): one { payload, sink } error settle per voice turn. */
    abortTurns(id, { late = false } = {}) {   // late: a Stop (the process lives on), so the stopped turn's result may still arrive
      const k = String(id);
      const list = q.get(k) || [];
      held.delete(k); dropped.delete(k);
      q.delete(k);
      running.delete(k); unprompted.delete(k); during.delete(k);
      if (late && list.length) stale.set(k, Date.now()); else stale.delete(k);
      return list.filter((e) => e.voice).map((e) => out(k, e, errorReplyPayload(k)));
    },
    settle(id, m) { const t = this.settleTurn(id, m); return t ? t.payload : null; },
    abort(id, o) { return this.abortTurns(id, o).map((t) => t.payload); },
  };
}

module.exports = { createTurnQueue, errorReplyPayload, replyPayload, SAY_MAX, VOICE_INSTRUCTION, withVoiceInstruction, stripVoiceInstruction, extractSay, plainSpeech, capSpeech, fallbackSummary, speechFor };
