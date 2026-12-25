// MCP servers carried by a project handoff. Only remote servers (http/sse: url + headers) travel: a stdio command is a
// local path that would not work on another machine. Header values are secrets: they go only over the encrypted link
// (message 'ho-mcp', held in memory) and into the receiving account's config, or for Agent Office's own servers into
// the receiver's sealed token store. Nothing here logs or records them.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const SC = require('./shared-config.js');
const MS = require('./mcp-servers.js');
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

const slashed = (p) => String(p).replace(/\\/g, '/').replace(/(.)\/+$/, '$1').toLowerCase();
/**
 * The key of a folder under `projects` in a .claude.json. On Windows the same folder is written with either slash and
 * any case, so an existing key is found by comparing normalized paths; a new key takes the style of the existing ones.
 */
function projectKey(config, dir, platform = process.platform) {
  if (platform !== 'win32') return dir;
  const keys = Object.keys(isObj(config?.projects) ? config.projects : {});
  if (keys.includes(dir)) return dir;
  const found = keys.find((k) => slashed(k) === slashed(dir));
  if (found) return found;
  if (keys.some((k) => k.includes('\\'))) return dir.replace(/\//g, '\\');
  return keys.some((k) => k.includes('/')) ? dir.replace(/\\/g, '/') : dir;
}

/** A read() that shows a .claude.json's entry for `dir` under exactly `dir`, however Windows spelled its key. */
const aliased = (read, dir, platform) => (file) => {
  const config = read(file);
  if (!isObj(config?.projects) || !dir) return config;
  const key = projectKey(config, dir, platform);
  return key === dir || !config.projects[key] ? config : { ...config, projects: { ...config.projects, [dir]: config.projects[key] } };
};

/**
 * The servers a project can take along, one item each: Agent Office's own (with their token) and the account's local,
 * user and shared ones. `checked` is the default choice: the project's local servers and the office servers that apply to
 * it (assigned to it or to all projects); user and shared ones are unchecked. The repo's .mcp.json is left out: it travels with git and shadows the others.
 * @param {{ account: any, home: string, cwd: string, appServers?: any[], projectId?: string, tokenOf?: (id: string) => string, read?: (f: string) => any, platform?: NodeJS.Platform }} o
 * @returns {{ items: any[], skipped: string[] }}
 */
function collect({ account, home, cwd, appServers = [], projectId = '', tokenOf = () => '', read, platform }) {
  const rd = aliased(read || ((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }), cwd, platform);
  const items = [];
  const skipped = [];
  const seen = new Set();
  const add = (name, config, item) => {
    if (!okName(name) || seen.has(name)) return;
    seen.add(name);
    const p = portable(config);
    if (p && items.length < MAX_SERVERS) items.push({ name, config: p, ...item });
    else skipped.push(name);
  };
  const office = {};
  for (const s of MS.serversFor(appServers.filter((x) => !x.held), projectId)) {
    if (office[s.name]) continue;
    const token = s.type === 'stdio' ? '' : tokenOf(s.id) || '';
    office[s.name] = MS.serverConfig(s, token);
    add(s.name, office[s.name], { source: 'office', checked: true, token });
  }
  const plan = SC.mcpPlan({ account, home, cwd, office, read: rd });
  for (const n of Object.keys(plan.own.project)) seen.add(n);
  for (const [name, c] of Object.entries(plan.own.local)) add(name, c, { source: 'local', checked: true });
  for (const [name, c] of Object.entries(plan.own.user)) add(name, c, { source: 'user', checked: false });
  for (const [name, c] of Object.entries(plan.servers)) add(name, c, { source: 'shared', checked: false });
  return { items, skipped: skipped.slice(0, MAX_SERVERS) };
}

/** The items chosen by name; without a choice, the default ones. */
const pick = (items, names) => items.filter((i) => (Array.isArray(names) ? names.includes(i.name) : i.checked));

/** What the sender's confirm dialog shows: nothing, "the other device needs an update", or one checkbox per server. */
const confirmMode = (items, peerMcp) => (!items.length ? 'none' : peerMcp ? 'pick' : 'old');

/** Items → the body of a 'ho-mcp' message: file configs as they are, office servers as definition plus token. */
function payload(items) {
  const servers = {};
  const office = [];
  for (const i of items) {
    if (i.source === 'office') office.push({ name: i.name, type: i.config.type, url: i.config.url, token: i.token || '' });
    else servers[i.name] = i.config;
  }
  return { servers, office };
}

/** Office servers as received → only well-formed remote ones. */
function cleanOffice(list) {
  return (Array.isArray(list) ? list : []).slice(0, MAX_SERVERS).flatMap((s) => {
    const p = isObj(s) && okName(s.name) ? portable({ type: s.type, url: s.url }) : null;
    return p ? [{ name: s.name, type: p.type, url: p.url, token: typeof s.token === 'string' && s.token.length <= 8192 ? s.token : '' }] : [];
  });
}

/**
 * Registers received office servers for a project through `add`, the MCP panel's own add path: it seals the token in
 * this machine's store and writes no config file. A server `add` refuses (name already used) is left as it is.
 * @param {{ list: any, projectId: string, add: (form: any, token: string) => { ok: boolean } }} o
 */
function registerOffice({ list, projectId, add }) {
  const added = [];
  const kept = [];
  for (const { token, ...s } of cleanOffice(list)) (add({ ...s, scope: projectId }, token).ok ? added : kept).push(s.name);
  return { added, kept };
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
 * @param {{ file: string, keys: string[], servers: any, ledgerFile: string, platform?: NodeJS.Platform }} o
 * @returns {{ added: string[], kept: string[] }}
 */
function merge({ file, keys: wanted, servers, ledgerFile, platform }) {
  const incoming = Object.entries(split(servers).servers);
  const added = [];
  const kept = [];
  if (!incoming.length) return { added, kept };
  const config = readJsonFile(file);
  let ledger = {};
  try { ledger = readJsonFile(ledgerFile); } catch { /* a broken ledger only means nothing is overwritten */ }
  const keys = wanted[0] === 'projects' ? ['projects', projectKey(config, wanted[1], platform), ...wanted.slice(2)] : wanted;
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

/** The chosen servers that fit in one 'ho-mcp' message (link-wire.js closes the link on a longer line); the rest by name. */
function fit(items, max = 60000) {
  const out = [];
  const tooLarge = [];
  for (const i of items) {
    if (Buffer.byteLength(JSON.stringify({ t: 'ho-mcp', id: 'x'.repeat(64), ...payload([...out, i]) })) > max) tooLarge.push(i.name);
    else out.push(i);
  }
  return { items: out, tooLarge };
}

module.exports = { portable, split, projectKey, aliased, collect, pick, confirmMode, payload, cleanOffice, registerOffice, merge, fit };
