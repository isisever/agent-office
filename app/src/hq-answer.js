'use strict';
// Desktop HQ board "Answer": the reply typed into a card that waits for the person (status needs-approval).
// Pure helpers; main.js wires them to the same answer path the phone uses (ctlOpNow 'answer') and to chat:send.

const MAX_REPLY = 4000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The text to send: trimmed, capped, or '' when there is nothing to send (the Send button stays disabled). */
function cleanReply(text) {
  return typeof text === 'string' ? text.trim().slice(0, MAX_REPLY) : '';
}

/** Whether a card can take an inline reply: a valid id and a task that waits for an answer. */
function canReply(task) {
  return Boolean(task && typeof task.id === 'string' && ID_RE.test(task.id) && task.status === 'needs-approval');
}

/**
 * What to do with a reply for a session: answer its open ask (a question takes the text as its answer, a permission or
 * plan takes it as a denial with feedback, exactly like the phone) or, with no open ask, send it as a normal message.
 * `asks` is the session's open asks ([{ id, kind }]).
 */
function replyPlan(asks, text) {
  const body = cleanReply(text);
  if (!body) return { op: 'none' };
  const ask = (Array.isArray(asks) ? asks : []).find((a) => a && a.id);
  return ask ? { op: 'answer', askId: String(ask.id), answer: { text: body } } : { op: 'send', text: body };
}

const PASS_THROUGH = ['stale', 'failed', 'not-allowed', 'unsupported'];

/** The refusal shown for a failed reply: the real reason when it is a known one, 'locked' stays, anything else is 'not-running'. */
function refusalOf(res) {
  if (res === 'locked') return 'locked';
  return PASS_THROUGH.includes(res) ? res : 'not-running';
}

module.exports = { MAX_REPLY, cleanReply, canReply, replyPlan, refusalOf };
