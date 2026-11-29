'use strict';
// A phone's ctl-retry: one HQ task retried through HQ.retryTask (idempotent: the old row is dismissed before the first
// await, so a second identical op finds it not retryable and sends nothing).
const HQ = require('./hq');

/** retryTask refusal -> the ack reason on the wire (anything unknown is 'failed'). */
const RETRY_REASONS = ['not-retryable', 'has-after', 'request-gone', 'open-cap', 'read-only', 'no-brief', 'failed'];
/** The desktop card shows these locale keys (hq.stage.refused.*; an unmapped refusal reads as notResumable). */
const REFUSED_KEYS = { 'open-cap': 'openCap', 'read-only': 'readOnly' };
const refusedKey = (reason) => REFUSED_KEYS[reason] || 'notResumable';

/** deps: { load, save, brief, dispatch, maxOpen, writable } -> 'ok' | a reason from RETRY_REASONS */
async function ctlRetry(deps, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return 'not-retryable';
  if (deps.writable === false) return 'read-only';
  const r = await HQ.retryTask(deps, id);
  if (r.ok) return 'ok';
  return RETRY_REASONS.includes(r.refused) ? r.refused : 'failed';
}
module.exports = { ctlRetry, refusedKey, RETRY_REASONS };
