'use strict';
// Two-way text clipboard sync over the rd stream. Electron has no clipboard change event, so the local
// clipboard is polled; changes are debounced, capped in size, and a value that just arrived from the peer
// is never sent back (loop suppression).
const { FRAME, MAX_CLIP_BYTES, packFrame } = require('./rd-core');

/**
 * opts: clipboard ({readText, writeText}), send(frameBuffer) or sendText(text), maxBytes, debounceMs, pollMs,
 *       setTimer/clearTimer (injectable for tests).
 */
function createClipSync(opts) {
  const cb = opts.clipboard, send = opts.send, sendText = opts.sendText, max = opts.maxBytes || MAX_CLIP_BYTES;
  const debounceMs = opts.debounceMs ?? 250, pollMs = opts.pollMs ?? 500;
  const setT = opts.setTimer || setTimeout, clearT = opts.clearTimer || clearTimeout;
  let last = null, poll = null, pending = null, running = false;

  const read = () => { try { return cb.readText() || ''; } catch { return ''; } };
  function flush() {
    pending = null;
    const t = read();
    if (t === last || t === '') return;
    last = t;
    if (Buffer.byteLength(t) > max) return; // too big: remembered (not retried) but never sent
    if (sendText) sendText(t); else send(packFrame(FRAME.CLIP, Buffer.from(t)));
  }
  function tick() {
    if (!running) return;
    if (read() !== last && !pending) pending = setT(flush, debounceMs);
    poll = setT(tick, pollMs);
  }
  return {
    /** Start watching; the current clipboard content is the baseline and is not sent. */
    start() { if (running) return; running = true; last = read(); poll = setT(tick, pollMs); },
    stop() { running = false; if (poll) clearT(poll); if (pending) clearT(pending); poll = pending = null; },
    /** Payload of a received CLIP frame. Returns true when it was written locally. */
    receive(payload) {
      if (!Buffer.isBuffer(payload) || payload.length === 0 || payload.length > max) return false;
      const t = payload.toString('utf8');
      if (t === last) return false;
      last = t; // remember first so the next poll does not echo it back
      try { cb.writeText(t); } catch { return false; }
      return true;
    },
  };
}

module.exports = { createClipSync };
