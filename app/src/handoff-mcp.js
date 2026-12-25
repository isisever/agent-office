// MCP servers carried by a project handoff. Only remote servers (http/sse: url + headers) travel: a stdio command is a
// local path that would not work on another machine. Header values are secrets: they go only over the encrypted link
// (message 'ho-mcp', held in memory) and into the receiving account's config. Nothing here logs or records them.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const SC = require('./shared-config.js');
const { renameRetry } = require('./sealed.js');

const MAX_SERVERS = 64;
const MAX_HEADERS = 32;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'];
const BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const okName = (n) => typeof n === 'string' && n.length > 0 && n.length <= 80 && !BAD_KEYS.includes(n) && ![...n].some((c) => c.charCodeAt(0) < 32);

/** The portable form { type, url, headers? } of a server config, or null when it cannot work on another machine. */
function portable(c) {
  if (!isObj(c) || typeof c.url !== 'string' || c.url.length > 2048) return null;
  const type = c.type || 'http';
  if (type !== 'http' && type !== 'sse') return null;
  let u;
  try { u = new URL(c.url); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || LOOPBACK.includes(u.hostname)) return null;
  const headers = Object.entries(isObj(c.headers) ? c.headers : {})
    .filter(([k, v]) => okName(k) && typeof v === 'string' && v.length <= 8192).slice(0, MAX_HEADERS);
  return { type, url: c.url, ...(headers.length ? { headers: Object.fromEntries(headers) } : {}) };
}

/** { name: config } → { servers (portable ones), skipped (names that are not transferred) }. */
function split(all) {
  const servers = [];
  const skipped = [];
  for (const [name, c] of Object.entries(isObj(all) ? all : {})) {
    if (!okName(name)) continue;
    const p = portable(c);
    if (p && servers.length < MAX_SERVERS) servers.push([name, p]);
    else skipped.push(name);
  }
  return { servers: Object.fromEntries(servers), skipped: skipped.slice(0, MAX_SERVERS) };
}

/**
 * The servers a session of this project gets (same plan as the MCP panel): the account's own local and user servers,
 * shared ones and Agent Office's own. The repo's .mcp.json is left out: it travels with git and shadows the others.
 * @param {{ account: any, home: string, cwd: string, office?: any, read?: (f: string) => any }} o
 */
function collect({ account, home, cwd, office = null, read }) {
  const rd = read || ((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } });
  const plan = SC.mcpPlan({ account, home, cwd, office, read: rd });
  const all = { ...plan.servers, ...plan.own.user, ...plan.own.local };
  for (const n of Object.keys(plan.own.project)) delete all[n];
  return split(all);
}

const sameDigest = (c) => crypto.createHash('sha256').update(JSON.stringify(c)).digest('hex');
const readJsonFile = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* new file */ }
  const tmp = `${file}.ao-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode });
  renameRetry(tmp, file);
}

/**
 * Merges received servers into `file` under `keys` (e.g. ['projects', dir, 'mcpServers']). An existing entry with the
 * same name is replaced only when an earlier handoff wrote it and nobody changed it since (ledger: digests only).
 * @param {{ file: string, keys: string[], servers: any, ledgerFile: string }} o
 * @returns {{ added: string[], kept: string[] }}
 */
function merge({ file, keys, servers, ledgerFile }) {
  const incoming = Object.entries(split(servers).servers);
  const added = [];
  const kept = [];
  if (!incoming.length) return { added, kept };
  const config = readJsonFile(file);
  let ledger = {};
  try { ledger = readJsonFile(ledgerFile); } catch { /* a broken ledger only means nothing is overwritten */ }
  let map = config;
  for (const k of keys) { if (!isObj(map[k])) map[k] = {}; map = map[k]; }
  const id = JSON.stringify([file, ...keys]);
  const mine = isObj(ledger[id]) ? ledger[id] : {};
  for (const [name, c] of incoming) {
    if (Object.hasOwn(map, name) && mine[name] !== sameDigest(map[name])) { kept.push(name); continue; }
    map[name] = c;
    mine[name] = sameDigest(c);
    added.push(name);
  }
  if (added.length) {
    writeAtomic(file, config);
    writeAtomic(ledgerFile, { ...ledger, [id]: mine });
  }
  return { added, kept };
}

/** The servers that fit in one 'ho-mcp' message (link-wire.js closes the link on a longer line); the rest by name. */
function fit(servers, max = 60000) {
  const out = {};
  const tooLarge = [];
  for (const [name, c] of Object.entries(servers)) {
    const next = { ...out, [name]: c };
    if (Buffer.byteLength(JSON.stringify({ t: 'ho-mcp', id: 'x'.repeat(64), servers: next })) > max) tooLarge.push(name);
    else out[name] = c;
  }
  return { servers: out, tooLarge };
}

module.exports = { portable, split, collect, merge, fit };
