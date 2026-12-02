// v3.215 the voice turns in flight (a phone's ctl-send with voice: true). A turn always settles exactly once: with its spoken
// reply, or with an EMPTY reply when it errored, was stopped, never started (non-GUI chat, refused, dropped) or was
// superseded. The phone treats an empty reply as "nothing to say" and goes back to listening instead of waiting forever.
'use strict';

const EMPTY = Object.freeze({ say: '', text: '' });

function createVoiceTurns() {
  const turns = new Map();   // chat id -> { sink } (sink may be null for the desktop's own voice conversation)

  function settle(id, payload) {
    const t = turns.get(id);
    if (!t) return false;
    turns.delete(id);
    if (t.sink) { try { t.sink(payload); } catch (e) { console.error('voice sink:', e.message); } }
    return true;
  }

  return {
    has: (id) => turns.has(id),
    /** A new voice turn: an earlier one still waiting is settled empty first (its phone must not wait for this one's reply). */
    begin(id, sink) {
      settle(id, EMPTY);
      turns.set(id, { sink: typeof sink === 'function' ? sink : null });
    },
    /** The turn's result message: speak it, or settle empty on an error. Returns { payload, sink } to route a sinkless turn. */
    finish(id, m, payloadFor) {
      const t = turns.get(id);
      if (!t) return null;
      const good = m && m.is_error !== true && typeof m.result === 'string';
      const payload = good ? payloadFor(id, m.result) : EMPTY;
      turns.delete(id);
      if (t.sink) { try { t.sink(payload); } catch (e) { console.error('voice sink:', e.message); } return { payload, routed: true }; }
      return { payload, routed: false };
    },
    /** The turn ended without a result (stop, exit, refusal, a typed message took over): the phone is told "no reply". */
    abort: (id) => settle(id, EMPTY),
    /** A turn that never started: tell its sink at once (before begin, so there is nothing to clean up). */
    refuse(sink) { if (typeof sink === 'function') { try { sink(EMPTY); } catch (e) { console.error('voice sink:', e.message); } } },
  };
}

module.exports = { createVoiceTurns, EMPTY };
