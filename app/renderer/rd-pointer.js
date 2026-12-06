'use strict';
// Viewer pointer coalescing (pure, no DOM): pointer moves are remembered as the latest position only and sent at most
// once per animation frame, so a 1000 Hz mouse never floods the stream and a stale position is never queued.
// Any other event (button, wheel, key) flushes the pending move first so ordering stays correct.
(function (root) {
  /**
   * @param {(e: any) => void} send  sends one input event
   * @param {(fn: () => void) => any} schedule  runs fn once on the next frame (requestAnimationFrame)
   */
  function createPointerCoalescer(send, schedule) {
    let pending = null; let scheduled = false;
    const stats = { moves: 0, sent: 0, other: 0 };
    const flush = () => { scheduled = false; if (pending) { const p = pending; pending = null; stats.sent++; send({ k: 'move', x: p.x, y: p.y }); } };
    return {
      move(x, y) { stats.moves++; pending = { x, y }; if (!scheduled) { scheduled = true; schedule(flush); } },
      /** Sends a non-move event after flushing the latest pending move. */
      event(e) { flush(); stats.other++; send(e); },
      flush,
      /** Counters since the last call (then reset). */
      takeStats() { const s = { ...stats }; stats.moves = stats.sent = stats.other = 0; return s; },
    };
  }
  /**
   * Runs fn once on the next animation frame, or after fallbackMs when no frame comes (requestAnimationFrame is paused for
   * a window that is not frontmost/visible, which would freeze every pointer move). Whichever fires first wins.
   */
  function scheduleFrame(fn, raf, timeout, fallbackMs = 16) {
    let done = false; const run = () => { if (done) return; done = true; fn(); };
    raf(run); timeout(run, fallbackMs);
  }
  /** H.264 codec string for the baseline fallback, with a level that fits w x h at fps (3.1 = 720p30, 4.0 = 1080p30, 4.2 = 1080p60). */
  function h264BaselineCodec(w, h, fps) {
    const rate = Math.ceil(w / 16) * Math.ceil(h / 16) * fps;   // macroblocks per second
    const level = rate <= 108000 ? '1F' : rate <= 245760 ? '28' : '2A';
    return `avc1.42E0${level}`;
  }
  /**
   * Viewer keyframe-request policy. The first request goes out at once; while the keyframe is still awaited a retry is
   * allowed only after an exponentially growing wait (base, 2x, 4x ... max), so a 200 KB keyframe that is merely in flight
   * on a slow link is not asked for again and again (each extra request makes the host encode and send another one).
   * got() ends the wait. now() is injectable for tests.
   */
  function createKeyframeGate(now = Date.now, baseMs = 750, maxMs = 6000, holdMs = 1000) {
    let last = -Infinity; let waitMs = baseMs; let waiting = false; let gotAt = -Infinity;
    return {
      request() {
        const t = now();
        if (!waiting && t - gotAt < holdMs) return false;   // a keyframe just arrived: do not ask for another at once
        if (!waiting) { waiting = true; waitMs = baseMs; last = t; return true; }
        if (t - last < waitMs) return false;
        last = t; waitMs = Math.min(maxMs, waitMs * 2); return true;
      },
      got() { if (waiting) gotAt = now(); waiting = false; waitMs = baseMs; },
      /** New decoder or decoder error: a keyframe is needed now, no hold-off. */
      reset() { waiting = false; waitMs = baseMs; gotAt = -Infinity; },
      isWaiting() { return waiting; },
    };
  }
  /* global module */
  if (typeof module !== 'undefined' && module.exports) module.exports = { scheduleFrame, createPointerCoalescer, h264BaselineCodec, createKeyframeGate }; else root.rdPointer = { scheduleFrame, createPointerCoalescer, h264BaselineCodec, createKeyframeGate };
})(typeof window !== 'undefined' ? window : globalThis);
