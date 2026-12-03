// Voice conversation talk-over: a short ring buffer of microphone blocks kept while the reply is spoken (pure; tested with
// node --test test/voice-ring.test.mjs). Nothing is streamed to the transcriber during speech (it would hear the reply), so
// when a barge-in triggers, the last ~500 ms are flushed first and the person's first word is not clipped.

/**
 * @param {{ maxMs?: number }} o keep at most about `maxMs` of audio (the oldest blocks are dropped first)
 */
export function createAudioRing({ maxMs = 500 } = {}) {
  /** @type {{ data: ArrayBuffer, ms: number }[]} */
  let blocks = [];
  let total = 0;
  return {
    push(data, ms) {
      blocks.push({ data, ms });
      total += ms;
      while (blocks.length > 1 && total - blocks[0].ms >= maxMs) total -= blocks.shift().ms;
    },
    /** The buffered blocks, oldest first; the ring is emptied. */
    drain() {
      const out = blocks.map((b) => b.data);
      blocks = [];
      total = 0;
      return out;
    },
    get ms() { return total; },
  };
}
