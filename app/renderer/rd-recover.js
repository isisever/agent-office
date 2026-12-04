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
  /** Next encoder config after a failure: a broken hardware encoder falls back to software (same codec); anything else stays. */
  function nextEncoderConfig(cfg) {
    return cfg && cfg.hardwareAcceleration === 'prefer-hardware' ? { ...cfg, hardwareAcceleration: 'prefer-software' } : cfg;
  }
  /* global module */
  if (typeof module !== 'undefined' && module.exports) module.exports = { createRecovery, nextEncoderConfig }; else root.rdRecover = { createRecovery, nextEncoderConfig };
})(typeof window !== 'undefined' ? window : globalThis);
