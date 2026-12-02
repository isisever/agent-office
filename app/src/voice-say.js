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

const CLOSED_RE = /<say>([\s\S]*?)<\/say>/gi;
const OPEN_TAIL_RE = /<say>[\s\S]*$/i;   // a block still streaming in (no closing tag yet)
const STRAY_RE = /<\/?say>/gi;

/**
 * Splits a reply: `say` is the text of the first <say> block ('' when none), `rest` is the reply with every <say> block
 * (also an unclosed one and stray tags) removed, so the tag is never shown raw.
 * @returns {{ say: string, rest: string, found: boolean }}
 */
function extractSay(text) {
  const s = String(text ?? '');
  let say = '';
  let found = false;
  const closed = s.replace(CLOSED_RE, (_m, inner) => { if (!found) { found = true; say = String(inner).replace(/\s+/g, ' ').trim(); } return ''; });
  const rest = closed.replace(OPEN_TAIL_RE, '').replace(STRAY_RE, '').replace(/^\s+/, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  return { say, rest, found };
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

module.exports = { replyPayload, SAY_MAX, VOICE_INSTRUCTION, withVoiceInstruction, stripVoiceInstruction, extractSay, plainSpeech, capSpeech, fallbackSummary, speechFor };
