// A voice message sent to a TERMINAL (PTY) tab has no turn queue and no <say> instruction: claude's reply is only in the
// transcript. One pending voice turn per tab (later voice messages replace it: claude merges messages sent mid-turn, so
// there is not one result per message); it settles when the tab next goes idle, speaking the tab's last answer, and is
// refused (the phone goes back to listening) when no idle comes in time. Pure: main.js supplies the clock and the readers.
'use strict';

const MAX_MS = 120000;   // no end of turn within this: give up, the phone listens again (its own timeout is 180 s)
const START_MS = 6000;   // the tab never showed a busy turn within this: the message started nothing

/**
 * stateOf(id) -> 'busy' | 'idle' | 'permission' | 'gone'; lastAnswer(id) -> the tab's last assistant text;
 * speak(text) -> the payload to deliver ({ say, text }); deliver(id, sink, payload|null): payload null = nothing to say.
 */
/** A voice message to a terminal (non-GUI) tab is tracked here; a GUI chat has its own turn queue. */
const wantsTermVoice = (gui, opts) => !gui && Boolean(opts) && opts.voice === true;

function createTermVoice({ stateOf, lastAnswer, speak, deliver, now = Date.now, maxMs = MAX_MS, startMs = START_MS }) {
  const pending = new Map();   // tab id -> { sink, at, base, sawBusy, priorTurn, idleSince }
  return {
    /** A voice message went to the tab: it replaces an earlier pending one (that one is released, the phone listens again). */
    start(id, sink) {
      const k = String(id);
      const prev = pending.get(k);
      if (prev) deliver(k, prev.sink, null);
      // base: the answer already there (only a newer one is the reply); priorTurn: the tab was mid-turn, whose end is not ours
      pending.set(k, { sink: typeof sink === 'function' ? sink : null, at: now(), base: lastAnswer(k) || '', sawBusy: false, priorTurn: stateOf(k) === 'busy', idleSince: 0 });
    },
    /** Look at every pending tab; settle the ones whose turn ended or that ran out of time. */
    tick() {
      for (const [k, e] of [...pending]) {
        const s = stateOf(k);
        const t = now();
        if (s === 'busy') { if (!e.priorTurn) e.sawBusy = true; e.idleSince = 0; }
        else if (s === 'idle' && !e.idleSince) { e.idleSince = t; if (e.priorTurn) { e.priorTurn = false; e.sawBusy = false; } }   // the earlier turn ended: now wait for ours
        let end = null;   // undefined = keep waiting, null = settle empty, string = speak it
        if (s === 'gone' || t - e.at > maxMs) end = null;
        else if (s === 'idle') {
          const ans = lastAnswer(k) || '';
          const fresh = ans && ans !== e.base;
          if (e.sawBusy && fresh) end = ans;
          else if (t - e.idleSince > startMs) end = fresh ? ans : null;   // quiet for a while: a late-seen turn is spoken, nothing new is refused
          else continue;
        } else continue;
        pending.delete(k);
        const payload = end ? speak(end) : null;
        deliver(k, e.sink, payload && payload.say ? payload : null);
      }
    },
    /** Stop or exit: the pending turn is released. */
    abort(id) {
      const k = String(id);
      const e = pending.get(k);
      if (!e) return;
      pending.delete(k);
      deliver(k, e.sink, null);
    },
    /** True when the tab's pending turn is a phone's (it has a sink): the desktop's think-timeout must not release it. */
    hasSink(id) { const e = pending.get(String(id)); return Boolean(e && e.sink); },
    size: () => pending.size,
  };
}

module.exports = { createTermVoice, wantsTermVoice, MAX_MS, START_MS };
