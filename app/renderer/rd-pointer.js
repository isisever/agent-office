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
  /** H.264 codec string for the baseline fallback, with a level that fits w x h at fps (3.1 = 720p30, 4.0 = 1080p30, 4.2 = 1080p60). */
  function h264BaselineCodec(w, h, fps) {
    const rate = Math.ceil(w / 16) * Math.ceil(h / 16) * fps;   // macroblocks per second
    const level = rate <= 108000 ? '1F' : rate <= 245760 ? '28' : '2A';
    return `avc1.42E0${level}`;
  }
  /* global module */
  if (typeof module !== 'undefined' && module.exports) module.exports = { createPointerCoalescer, h264BaselineCodec }; else root.rdPointer = { createPointerCoalescer, h264BaselineCodec };
})(typeof window !== 'undefined' ? window : globalThis);
