'use strict';
// The MCP servers a Claude Code session actually loaded, read from its stream-json `system`/`init` message
// (`mcp_servers: [{ name, status }]`). Pure, so it is testable: gui-proc.js feeds every message through it.

const MAX_SERVERS = 100;
const MAX_NAME = 120;
const STATUSES = ['connected', 'needs-auth', 'failed', 'pending', 'disabled'];

/** claude.ai connectors are named "claude.ai <Name>" (their tools are mcp__claude_ai_*); the app never configures them. */
const isConnector = (name) => /^claude\.ai\s/i.test(String(name || ''));

/**
 * The live servers an init message reports, or null when the message is not an init (so callers keep the old list).
 * Unknown statuses are kept as 'unknown'; only a name and a status ever leave this function (no config, no token).
 * @param {any} msg @returns {{ name: string, status: string, connector: boolean }[] | null}
 */
function liveServersOf(msg) {
  if (!msg || typeof msg !== 'object' || msg.type !== 'system' || msg.subtype !== 'init') return null;
  if (!Array.isArray(msg.mcp_servers)) return [];
  const out = [];
  for (const s of msg.mcp_servers) {
    if (!s || typeof s !== 'object' || typeof s.name !== 'string') continue;
    const name = s.name.trim().slice(0, MAX_NAME);
    if (!name) continue;
    const status = typeof s.status === 'string' ? s.status.trim().toLowerCase() : '';
    out.push({ name, status: STATUSES.includes(status) ? status : 'unknown', connector: isConnector(name) });
    if (out.length >= MAX_SERVERS) break;
  }
  return out;
}

/**
 * True when the app configures a server the live session does not have (added or connected after the session
 * started). Connectors are ignored on both sides: the app does not configure them. With no live list yet
 * (null: no init seen), nothing can differ.
 * @param {string[]} configured names the app expects the session to load
 * @param {{ name: string }[] | null} live
 */
function liveDiffers(configured, live) {
  if (!Array.isArray(live)) return false;
  const have = new Set(live.map((s) => s.name));
  return (configured || []).some((n) => !isConnector(n) && !have.has(n));
}

module.exports = { liveServersOf, liveDiffers, isConnector };
