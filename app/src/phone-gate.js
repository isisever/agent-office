'use strict';
// A phone's chat message is typed into a session only when the previous turn is over. Claude Code absorbs a message that
// arrives mid-turn (queued_command / absorbed_mid_turn): it never gets its own turn, so it never gets its own reply.
// The gate holds the next message until the tab was seen busy after the last one and is idle again. A tab that never
// shows busy (the turn was too short to notice) is released after graceMs.

/**
 * @param {{ now?: () => number, graceMs?: number }} [o]
 */
function createPhoneGate({ now = Date.now, graceMs = 8000 } = {}) {
  const typed = new Map();   // key -> { at, sawBusy }
  return {
    /** A phone message was typed into the tab. */
    typed(key) { typed.set(String(key), { at: now(), sawBusy: false }); },
    /** May the next phone message be typed now? `busy` = the tab's live state (a turn runs or an ask is open). */
    ready(key, busy) {
      const k = String(key);
      const e = typed.get(k);
      if (busy) { if (e) e.sawBusy = true; return false; }
      if (!e) return true;
      if (e.sawBusy || now() - e.at >= graceMs) { typed.delete(k); return true; }
      return false;   // typed a moment ago and the turn has not shown yet: not idle, only not started
    },
    forget(key) { typed.delete(String(key)); },
    pending(key) { return typed.has(String(key)); },
  };
}

/**
 * Is a tab really mid-turn (so a phone message would be absorbed)? A terminal tab is busy only when idleState says why
 * 'turn' or 'draft'. Other reasons ('session': not Claude, a shell tab or no pid file; 'agents': background work) are not
 * busy: chatSend refuses the first at once and the CLI accepts input in the second.
 * @param {{ gui?: boolean, liveBusy?: boolean, why?: string }} o
 */
function tabBusy({ gui, liveBusy, why }) {
  if (gui) return Boolean(liveBusy);
  return why === 'turn' || why === 'draft';
}

module.exports = { createPhoneGate, tabBusy };
