'use strict';
// VPN MFA (backlog 1b). Pure + injectable (no Electron; tested with node --test).
//
// The one-time code is secret for its whole life: it travels renderer -> main (one IPC call) -> adapter (stdin or a
// management socket) and nowhere else. It is never returned to the agent, never put in argv, a log line, a result text,
// settings or the transcript. The ao-vpn CLI only ever learns "connected", "cancelled" or "timeout".
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const MODES = ['none', 'ask', 'auth'];
const CODE_RE = /^\d{4,10}$/;
const ASK_MS = 120000;      // how long a code card waits for the person
const SHOWN_MS = 1500;      // how long the chat has to say it drew the card before the native window opens

/** Stored per-profile MFA metadata -> { [profileId]: { mode, account? } }. No secret is ever part of it. */
function normalizeMfa(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (typeof id !== 'string' || !id || id.length > 220 || !v || typeof v !== 'object') continue;
    const mode = MODES.includes(v.mode) ? v.mode : 'ask';
    const account = mode === 'auth' && typeof v.account === 'string' ? v.account.slice(0, 100) : '';
    if (mode === 'auth' && !account) continue;
    out[id] = account ? { mode, account } : { mode };
  }
  return out;
}
/** The mode of a profile; new profiles ask each time. */
const modeOf = (raw, profileId) => normalizeMfa(raw)[profileId] || { mode: 'ask' };
function withMode(raw, profileId, mode, account = '') {
  const all = normalizeMfa(raw);
  all[profileId] = MODES.includes(mode) ? (mode === 'auth' && account ? { mode, account: String(account).slice(0, 100) } : { mode: mode === 'auth' ? 'ask' : mode }) : { mode: 'ask' };
  return all;
}

// ---- CLI adapters: the code goes in on stdin (or a management socket), never in argv

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Config files of a client: `<dir>/<name><ext>` for the given dirs, as profile names. */
function configsIn(dirs, exts, readdir = (d) => fs.readdirSync(d)) {
  const out = new Map();
  for (const d of dirs) {
    let names = [];
    try { names = readdir(d); } catch { continue; }
    for (const f of names) {
      const ext = exts.find((e) => f.endsWith(e));
      if (ext !== undefined && f !== ext && !out.has(f.slice(0, f.length - ext.length))) out.set(f.slice(0, f.length - ext.length), path.join(d, f));
    }
  }
  return out;
}

/**
 * Starts `file args` and writes `lines` to its stdin, then closes it. The child keeps running (a VPN daemon) and is kept
 * in `children` so `down` and `status` can see it. The args never carry a secret (callers build them from a config path).
 */
function spawnWithStdin(spawn, file, args, lines, children, key) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }); } catch (e) { return reject(new Error(`${path.basename(file)} could not start`)); }
    child.once('error', () => reject(new Error(`${path.basename(file)} could not start`)));
    child.once('exit', () => { if (children.get(key) === child) children.delete(key); });
    children.set(key, child);
    child.stdin.on('error', () => {});
    child.stdin.end(`${lines.join('\n')}\n`);
    setTimeout(resolve, 0);
  });
}

/** Adapters that take the code on stdin. Each is only listed when its binary exists. Profiles are config files. */
function codeAdapters({ spawn = cp.spawn, which, home = os.homedir(), readdir, netMod = net, tmpdir = os.tmpdir() } = /** @type {any} */ ({})) {
  const children = new Map();
  const status = (id) => async (name) => (children.get(`${id}:${name}`) && children.get(`${id}:${name}`).exitCode === null ? 'connected' : 'disconnected');
  const down = (id) => async (name) => { const c = children.get(`${id}:${name}`); if (c) { try { c.kill('SIGTERM'); } catch { /* gone */ } children.delete(`${id}:${name}`); } };
  const list = [];

  // FortiGate. `openfortivpn -c <config>` asks for the one-time password on its stdin when stdin is not a terminal.
  const fort = which('openfortivpn');
  if (fort) {
    const cfgs = () => configsIn([path.join(home, '.config', 'openfortivpn'), '/etc/openfortivpn'], ['.conf', 'config'], readdir);
    list.push({ id: 'openfortivpn', acceptsCode: true, available: () => true, list: async () => [...cfgs().keys()], status: status('openfortivpn'),
      up: async (name) => upWith(name, null), upWithCode: (name, code) => upWith(name, code), down: down('openfortivpn') });
    const upWith = async (name, code) => {
      const f = cfgs().get(name); if (!f) throw new Error('no such openfortivpn config');
      await spawnWithStdin(spawn, fort, ['-c', f], code ? [code] : [], children, `openfortivpn:${name}`);
    };
  }
  // OpenConnect: `--passwd-on-stdin` reads each prompt's answer from stdin.
  const oc = which('openconnect');
  if (oc) {
    const cfgs = () => configsIn([path.join(home, '.config', 'openconnect')], ['.conf'], readdir);
    const upWith = async (name, code) => {
      const f = cfgs().get(name); if (!f) throw new Error('no such openconnect config');
      await spawnWithStdin(spawn, oc, ['--passwd-on-stdin', '--config', f], code ? [code] : [], children, `openconnect:${name}`);
    };
    list.push({ id: 'openconnect', acceptsCode: true, available: () => true, list: async () => [...cfgs().keys()], status: status('openconnect'),
      up: (name) => upWith(name, null), upWithCode: (name, code) => upWith(name, code), down: down('openconnect') });
  }
  // OpenVPN: the code is answered over the management interface (a unix socket in a private temp dir), not argv.
  const ov = which('openvpn');
  if (ov) {
    const cfgs = () => configsIn([path.join(home, '.config', 'openvpn'), '/opt/homebrew/etc/openvpn', '/usr/local/etc/openvpn'], ['.ovpn'], readdir);
    const upWith = async (name, code) => {
      const f = cfgs().get(name); if (!f) throw new Error('no such openvpn config');
      const dir = fs.mkdtempSync(path.join(tmpdir, 'ao-ovpn-'));
      const sock = path.join(dir, 'm.sock');
      const child = spawn(ov, ['--config', f, '--management', sock, 'unix', '--management-query-passwords', '--management-hold'], { stdio: 'ignore', windowsHide: true });
      children.set(`openvpn:${name}`, child);
      child.once('exit', () => { children.delete(`openvpn:${name}`); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
      if (code) await feedManagement(netMod, sock, code);
    };
    list.push({ id: 'openvpn', acceptsCode: true, available: () => true, list: async () => [...cfgs().keys()], status: status('openvpn'),
      up: (name) => upWith(name, null), upWithCode: (name, code) => upWith(name, code), down: down('openvpn') });
  }
  return list;
}

/** Waits for the management socket, releases the hold and answers the first password request with the code. */
async function feedManagement(netMod, sock, code, tries = 40) {
  let conn = null;
  for (let i = 0; i < tries && !conn; i++) {
    conn = await new Promise((res) => { const c = netMod.createConnection(sock); c.once('connect', () => res(c)); c.once('error', () => res(null)); });
    if (!conn) await sleep(100);
  }
  if (!conn) throw new Error('openvpn management interface did not come up');
  await new Promise((resolve) => {
    let buf = ''; let sent = false;
    const finish = () => { clearTimeout(t); conn.destroy(); resolve(); };
    const t = setTimeout(finish, 30000);
    conn.on('close', finish); conn.on('error', finish);
    conn.on('data', (d) => {
      buf += d;
      const m = /Need '([^']+)' (?:username\/password|password)/i.exec(buf);
      if (m && !sent) { sent = true; conn.write(`username "${m[1]}" ao\npassword "${m[1]}" "${String(code).replace(/["\\]/g, '')}"\nhold release\n`); setTimeout(finish, 500); }
    });
    conn.write('hold release\n');
  });
}

// ---- the code request broker (card in the chat, native window as the fallback)

/**
 * deps: { send(channel, payload), native(req) -> Promise<void> (opens the fallback window; it answers via submit/cancel),
 *   timeoutMs, shownMs, newId, setTimeout, clearTimeout }.
 * askCode({ profile, tab }) resolves { status: 'ok', code } | { status: 'cancelled' } | { status: 'timeout' }. The `ok` result
 * is for main -> adapter only; ao-vpn never sees it.
 */
function createCodeBroker(deps) {
  const pending = new Map();
  const tm = deps.setTimeout || setTimeout, ct = deps.clearTimeout || clearTimeout;
  const newId = deps.newId || (() => require('node:crypto').randomBytes(8).toString('hex'));
  const end = (id, v) => {
    const p = pending.get(id); if (!p) return false;
    pending.delete(id); ct(p.timer); ct(p.shownTimer);
    deps.send('vpn:codeDone', { id });
    p.resolve(v); return true;
  };
  return {
    askCode({ profile, tab }) {
      const id = newId();
      return new Promise((resolve) => {
        const timer = tm(() => end(id, { status: 'timeout' }), deps.timeoutMs || ASK_MS);
        const req = { id, tab: String(tab || ''), profile: String(profile.name).slice(0, 64), profileId: profile.id, expiresAt: Date.now() + (deps.timeoutMs || ASK_MS) };
        const p = { resolve, timer, shownTimer: null, shown: false, req };
        pending.set(id, p);
        deps.send('vpn:codeRequest', req);
        // TODO(phone): mirror this card to the paired phone once the phone/relay permission path has a generic prompt kind.
        p.shownTimer = tm(() => { if (pending.get(id) && !p.shown && deps.native) Promise.resolve(deps.native(req)).catch(() => end(id, { status: 'cancelled' })); }, deps.shownMs || SHOWN_MS);
      });
    },
    /** A chat drew the card for this request. */
    shown(id) { const p = pending.get(String(id)); if (p) p.shown = true; return Boolean(p); },
    /** The person typed the code. Returns false for a malformed code (the card stays) or an unknown request. */
    submit(id, code) {
      const p = pending.get(String(id));
      if (!p || typeof code !== 'string' || !CODE_RE.test(code)) return false;
      return end(String(id), { status: 'ok', code });
    },
    cancel(id) { return end(String(id), { status: 'cancelled' }); },
    open: () => [...pending.values()].map((p) => p.req),
  };
}

// ---- the up flow with MFA (pure; used by runCommand)

const FORTICLIENT_WAIT = 'waiting for you to enter the code in FortiClient';
/**
 * Brings a profile up. deps: { vpn, adapter caps via vpn.adapterOf, getMfa() -> raw, broker, tab, sleep, now, waitMs, pollMs }.
 * Returns { ok, text } | { ok:false, error }. The text is only ever "connected", "connecting", "cancelled" or "timeout" plus the id.
 */
async function upWithMfa(p, deps) {
  const mfa = modeOf(deps.getMfa(), p.id);
  const a = deps.vpn.adapterOf(p);
  const say = (s) => ({ ok: true, text: `${p.id}: ${s}` });
  if (a && a.acceptsCode && mfa.mode !== 'none') {
    let code = null;
    if (mfa.mode === 'auth') {
      code = await deps.vpn.codeFor(p);
      if (!code) return { ok: false, error: `no authenticator account is linked to '${p.name}'` };
    } else {
      const r = await deps.broker.askCode({ profile: p, tab: deps.tab });
      if (r.status !== 'ok') return { ok: false, error: `${p.id}: ${r.status}` };
      code = r.code;
    }
    try { await a.upWithCode(p.name, code); } finally { code = null; }
    return say(await deps.vpn.status(p).catch(() => 'unknown') === 'connected' ? 'connected' : 'connecting');
  }
  await deps.vpn.up(p);
  // FortiClient-managed (scutil) profiles: the OS client prompts for its own token; we only wait for the result.
  if (a && a.id === 'scutil' && mfa.mode !== 'none') {
    const slp = deps.sleep || sleep, now = deps.now || Date.now;
    const until = now() + (deps.waitMs || ASK_MS);
    for (;;) {
      if (await deps.vpn.status(p).catch(() => 'unknown') === 'connected') return { ok: true, text: `${p.id}: ${FORTICLIENT_WAIT}\n${p.id}: connected` };
      if (now() >= until) return { ok: false, error: `${p.id}: ${FORTICLIENT_WAIT}\n${p.id}: timeout` };
      await slp(deps.pollMs || 2000);
    }
  }
  return say(await deps.vpn.status(p).catch(() => 'unknown'));
}

module.exports = { MODES, CODE_RE, ASK_MS, FORTICLIENT_WAIT, normalizeMfa, modeOf, withMode, codeAdapters, configsIn, feedManagement, spawnWithStdin, createCodeBroker, upWithMfa };
