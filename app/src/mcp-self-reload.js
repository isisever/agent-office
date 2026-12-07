// "Reload tools" (agent-initiated MCP reconnect): a session whose remote MCP server gained tools asks Agent Office,
// through the office_reload_tools tool, to reconnect its MCP servers. Claude Code reads its MCP servers only at
// start, so the app restarts the tab with `--resume <same session>` once the tab is idle, then sends a short
// continuation prompt. The turn in progress is never killed: the request only marks the tab "reload pending".
// This file is the pure state machine; app/main.js feeds it the tab facts every tick (see checkSelfReload).
'use strict';

const PENDING_TTL_MS = 30 * 60 * 1000;   // a request that never finds the tab idle is dropped
const CONTINUE_PROMPT = 'MCP servers reconnected; continue the previous task.';
const RESULT_TEXT = 'Reload scheduled. End your turn now: do not call more tools. Agent Office will reopen this session with the same conversation and fresh MCP tools once your turn ends, then continue automatically. Do not ask the person to close or restart anything.';

/**
 * @param {{ now?: () => number, ttlMs?: number }} [o]
 */
function createSelfReload({ now = Date.now, ttlMs = PENDING_TTL_MS } = {}) {
  const pending = new Map();   // tab id → time the reload was requested
  return {
    /** known: whether the tab is a live session of this office. → { ok: true, text } | { ok: false, reason } */
    request(tab, known) {
      if (!tab || known !== true) return { ok: false, reason: 'unknown-session' };
      pending.set(tab, now());
      return { ok: true, text: RESULT_TEXT };
    },
    isPending: (tab) => pending.has(tab),
    cancel(tab) { pending.delete(tab); },
    /**
     * One pass for one tab. running: the tab has a live claude; blocker: why it must not be touched now ('' = idle);
     * sessionId: the live session to resume ('' when not known yet).
     * → 'none' (nothing pending, or dropped) | 'wait' (busy) | 'reload' (restart now; the request is consumed)
     */
    tick(tab, { running = false, blocker = '', sessionId = '' } = {}) {
      const at = pending.get(tab);
      if (at === undefined) return 'none';
      if (!running || now() - at > ttlMs) { pending.delete(tab); return 'none'; }
      if (blocker || !sessionId) return 'wait';
      pending.delete(tab);
      return 'reload';
    },
    tabs: () => [...pending.keys()],
  };
}

module.exports = { createSelfReload, CONTINUE_PROMPT, RESULT_TEXT, PENDING_TTL_MS };
