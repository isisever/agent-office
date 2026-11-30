'use strict';
// MCP context-bloat guard (no Electron, tested with node --test).
//
// A session that loads many MCP servers re-injects every tool list and server instruction after each compaction, so
// Claude Code can end in "Autocompact is thrashing". This module holds the pure pieces of the guard:
// - the thrash detector (>= 3 compact boundaries within 10 minutes, or the thrash error text),
// - the loaded MCP tool count (from the init message),
// - the failed MCP servers (name and status only, never a header, token or URL),
// - the per-project "only these MCP servers" list (Project.mcpOnly).

const WINDOW_MS = 10 * 60 * 1000;
const LIMIT = 3;
const MAX_NAME = 120;
const MAX_ONLY = 100;
const THRASH_TEXT = /autocompact is thrashing/i;
const FAILED = new Set(['failed', 'needs-auth']);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** True when a stream-json message carries the thrash error text (result, error, assistant text). */
function hasThrashText(msg) {
  if (!isObj(msg)) return false;
  if (typeof msg.result === 'string' && THRASH_TEXT.test(msg.result)) return true;
  if (typeof msg.error === 'string' && THRASH_TEXT.test(msg.error)) return true;
  if (isObj(msg.error) && typeof msg.error.message === 'string' && THRASH_TEXT.test(msg.error.message)) return true;
  const content = isObj(msg.message) ? msg.message.content : null;
  if (Array.isArray(content)) return content.some((c) => isObj(c) && typeof c.text === 'string' && THRASH_TEXT.test(c.text));
  return typeof content === 'string' && THRASH_TEXT.test(content);
}

/** The number of MCP tools an init message lists (names starting with mcp__), or null when it is not an init. */
function mcpToolCountOf(msg) {
  if (!isObj(msg) || msg.type !== 'system' || msg.subtype !== 'init' || !Array.isArray(msg.tools)) return null;
  return msg.tools.filter((t) => (typeof t === 'string' ? t : isObj(t) ? t.name : '')?.startsWith?.('mcp__')).length;
}

/**
 * A thrash detector for one session. feed(msg, now) reads one stream-json message; state() is
 * { thrashing, compacts (in the window), toolCount (MCP tools at init, or null) }. Once thrashing, it stays on
 * for the session (a restart makes a new detector).
 */
function createThrashDetector({ windowMs = WINDOW_MS, limit = LIMIT } = {}) {
  /** @type {number[]} */
  let stamps = [];
  let thrashing = false;
  let toolCount = null;
  return {
    feed(msg, now = Date.now()) {
      const before = thrashing;
      const count = mcpToolCountOf(msg);
      if (count !== null) toolCount = count;
      if (isObj(msg) && msg.type === 'system' && msg.subtype === 'compact_boundary') {
        stamps = [...stamps.filter((t) => now - t <= windowMs), now];
        if (stamps.length >= limit) thrashing = true;
      }
      if (hasThrashText(msg)) thrashing = true;
      return thrashing !== before;
    },
    state(now = Date.now()) {
      return { thrashing, compacts: stamps.filter((t) => now - t <= windowMs).length, toolCount };
    },
  };
}

/** The servers that failed to connect (failed, needs-auth) from mcp-live's list: { name, status } only. */
function failedServersOf(live) {
  if (!Array.isArray(live)) return [];
  return live.filter((s) => isObj(s) && typeof s.name === 'string' && FAILED.has(s.status))
    .map((s) => ({ name: s.name.slice(0, MAX_NAME), status: s.status }));
}

/** Project.mcpOnly as stored: a list of unique names, or null (all servers) for anything else. An empty list is a valid choice. */
function normalizeOnly(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const n of v) {
    if (typeof n !== 'string') continue;
    const name = n.trim().slice(0, MAX_NAME);
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= MAX_ONLY) break;
  }
  return out;
}

/** The entries of `servers` ({ name: config }) whose name is in `only`. */
function pickServers(servers, only) {
  const keep = new Set(only || []);
  return Object.fromEntries(Object.entries(isObj(servers) ? servers : {}).filter(([n]) => keep.has(n)));
}

module.exports = { WINDOW_MS, LIMIT, hasThrashText, mcpToolCountOf, createThrashDetector, failedServersOf, normalizeOnly, pickServers };
