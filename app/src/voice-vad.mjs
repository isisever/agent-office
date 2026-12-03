// Voice conversation: end-of-turn detection on the microphone level (pure; tested with node --test test/voice-vad.test.mjs).
// Fed with the RMS (0..1) and duration of each ~100 ms block; says when the person started and when they stopped.

/** RMS (0..1) of an Int16 block. */
export function rmsOf(pcm) {
  if (!pcm || !pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) { const v = pcm[i] / 32768; sum += v * v; }
  return Math.sqrt(sum / pcm.length);
}

/**
 * @param {{ threshold?: number, silenceMs?: number, minSpeechMs?: number, maxWaitMs?: number, maxTurnMs?: number }} o
 * feed(rms, ms) → 'wait' | 'speech' | 'end' | 'timeout'. 'end' = speech of at least minSpeechMs followed by silenceMs of quiet;
 * 'timeout' = nothing said for maxWaitMs, or the turn went past maxTurnMs.
 */
export function createVad({ threshold = 0.015, silenceMs = 900, minSpeechMs = 250, maxWaitMs = 20000, maxTurnMs = 60000 } = {}) {
  let speechMs = 0, quietMs = 0, total = 0, spoke = false;
  return {
    feed(rms, ms) {
      total += ms;
      if (rms >= threshold) { speechMs += ms; quietMs = 0; if (speechMs >= minSpeechMs) spoke = true; }
      else if (spoke) quietMs += ms;
      else speechMs = 0;   // a click shorter than minSpeechMs does not count
      if (spoke && quietMs >= silenceMs) return 'end';
      if (!spoke && total >= maxWaitMs) return 'timeout';
      if (total >= maxTurnMs) return spoke ? 'end' : 'timeout';
      return spoke ? 'speech' : 'wait';
    },
  };
}

/**
 * Barge-in detector for talk-over while the reply is spoken (headphones): true once the level has stayed at or above
 * `threshold` for `sustainMs` in a row. Higher than the end-of-turn threshold so a speaker leaking into the microphone
 * or a cough does not cut the reply off.
 */
export function createBargeDetector({ threshold = 0.04, sustainMs = 300 } = {}) {
  let loud = 0;
  return {
    feed(rms, ms) {
      loud = rms >= threshold ? loud + ms : 0;
      return loud >= sustainMs;
    },
  };
}
