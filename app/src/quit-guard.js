'use strict';
// Cmd+Q guard: the keyboard shortcut must be pressed `needed` times, each press within `windowMs` of the previous
// one, before the app quits. Pure logic with an injectable clock; main.js wires it to the menu accelerator.

/** @param {{ now?: () => number, needed?: number, windowMs?: number, debounceMs?: number }} [opts] */
function createQuitGuard({ now = Date.now, needed = 3, windowMs = 2000, debounceMs = 150 } = {}) {
  let count = 0;
  let last = 0;
  return {
    /** Register one press. `quit` is true on the final press; `remaining` is how many more presses are needed. */
    press() {
      const t = now();
      // Key repeat from a held shortcut re-fires within a few ms: it is not a new deliberate press.
      if (count > 0 && t - last < debounceMs) return { quit: false, count, remaining: needed - count, needed, ignored: true };
      if (count > 0 && t - last > windowMs) count = 0;
      last = t;
      count += 1;
      if (count >= needed) { count = 0; return { quit: true, count: needed, remaining: 0, needed }; }
      return { quit: false, count, remaining: needed - count, needed };
    },
    reset() { count = 0; last = 0; },
    /** Presses counted so far (0 once the window has lapsed). */
    get count() { return count > 0 && now() - last > windowMs ? 0 : count; },
    windowMs,
    needed,
  };
}

module.exports = { createQuitGuard };
