// Reconciles the bubbles a chat shows at once after a send ("pending") with the user messages the transcript
// reports later. A message sent while a turn is running is queued and only reaches the transcript after that
// turn, so the match must not be positional (first pending = first transcript message): it uses the text.

const WRAPPER_TAGS = /<(system-reminder|queued[-_ ]?message|user-message)\b[^>]*>[\s\S]*?<\/\1>/gi;

/** Text reduced to what identifies a message: no wrappers, image count lines, quotes or spacing differences. */
export function normalizeText(text) {
  return String(text ?? '')
    .replace(WRAPPER_TAGS, ' ')
    .replace(/^\s*>.*$/gm, ' ')                       // a quoted reply excerpt added by withReply
    .replace(/^\s*[[(]?\d+\s+images?[\])]?\s*$/gim, ' ')   // the "N images" note of a text-only echo
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*…$/, '')                            // the transcript's truncation marker (chat.js caps long text)
    .toLowerCase();
}

/** True when two messages are the same text once normalized (one may carry extra wrapper/context text). */
export function sameMessage(a, b) {
  return matchRank(a, b) > 0;
}

/** 2 = exact (normalized), 1 = partial (one contains the other, or a truncated copy is a prefix), 0 = different. */
function matchRank(a, b) {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return x === y ? 2 : 0;
  if (x === y) return 2;
  if (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x))) return 1;
  return 0;
}

/**
 * Index of the pending entry the transcript message `text` answers, or -1. Attachments never take part in the
 * match. An exact match wins over a partial one; among equals the oldest entry inside the time window wins, so identical repeated messages are consumed in order.
 * @param {{ text: string, at: number }[]} pending
 * @param {string} text
 * @param {number} now
 * @param {number} [windowMs]
 */
export function findPending(pending, text, now, windowMs = 6 * 3600 * 1000) {
  let partial = -1;
  for (let i = 0; i < pending.length; i++) {
    if (now - pending[i].at > windowMs) continue;
    const rank = matchRank(pending[i].text, text);
    if (rank === 2) return i;                       // an exact match beats an earlier partial one
    if (rank === 1 && partial < 0) partial = i;
  }
  return partial;
}

/**
 * Safety net: indexes of pending entries that must be dropped because the turn they were sent in has finished
 * (`turnEndedAt`, ms) and the transcript had `graceMs` to echo them. An interrupted, injected or rewrapped message
 * may never match by text; without this it would stay at the bottom as a ghost.
 * @param {{ text: string, at: number }[]} pending
 * @param {number} turnEndedAt
 * @param {number} now
 * @param {number} [graceMs]
 * @param {boolean} [busy] a turn runs again now: the next queued message is being handled, so nothing is stale yet
 */
export function staleAfterTurn(pending, turnEndedAt, now, graceMs = 3000, busy = false) {
  const out = [];
  if (busy || !turnEndedAt || now - turnEndedAt < graceMs) return out;
  for (let i = 0; i < pending.length; i++) if (pending[i].at <= turnEndedAt) out.push(i);
  return out;
}
