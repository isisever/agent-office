'use strict';
// Pure helper for the capture window: decides whether an encoder error is transient (rebuild the encoder and keep going)
// or persistent (end the session). A failure is fatal only when `max` failures land within `windowMs`.
(function (root) {
  /** @param {{ max?: number, windowMs?: number, now?: () => number }} [opts] */
  function createRecovery({ max = 3, windowMs = 10000, now = Date.now } = {}) {
    /** @type {number[]} */ let times = [];
    return {
      /** Records one failure. @returns {'recover' | 'fatal'} */
      failure() {
        const t = now();
        times = times.filter((x) => t - x < windowMs); times.push(t);
        return times.length >= max ? 'fatal' : 'recover';
      },
      count: () => times.length,
    };
  }
  /* global module */
  if (typeof module !== 'undefined' && module.exports) module.exports = { createRecovery }; else root.rdRecover = { createRecovery };
})(typeof window !== 'undefined' ? window : globalThis);
