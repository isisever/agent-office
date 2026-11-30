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
const crypto = require('node:crypto');

const AUTH = require('./vpn-auth.js');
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
    const e = account ? { mode, account } : { mode };
    if (v.append === true && mode !== 'none') e.append = true;   // password + code sent as ONE password (no separate challenge)
    out[id] = e;
  }
  return out;
}
/** The mode of a profile; new profiles ask each time. */
const modeOf = (raw, profileId) => normalizeMfa(raw)[profileId] || { mode: 'ask' };
function withMode(raw, profileId, mode, account = '', append = false) {
  const all = normalizeMfa(raw);
  all[profileId] = MODES.includes(mode) ? (mode === 'auth' && account ? { mode, account: String(account).slice(0, 100) } : { mode: mode === 'auth' ? 'ask' : mode }) : { mode: 'ask' };
  if (append === true && all[profileId].mode !== 'none') all[profileId].append = true;
  return all;
}

/**
 * One source of truth for "which authenticator account answers this profile": the account's own link (vpnProfile).
 * `accounts` is the authenticator metadata. Every linked profile reads as mode 'auth'; an 'auth' entry whose account no
 * longer links to it falls back to 'ask'.
 */
function syncLink(raw, accounts) {
  const all = normalizeMfa(raw);
  const linked = new Map();
  for (const a of Array.isArray(accounts) ? accounts : []) if (a && a.vpnProfile && !linked.has(a.vpnProfile)) linked.set(a.vpnProfile, a.id);
  const app = (id) => (all[id] && all[id].append ? { append: true } : {});
  for (const [id, v] of Object.entries(all)) if (v.mode === 'auth' && linked.get(id) !== v.account) all[id] = { mode: 'ask', ...app(id) };
  for (const [id, acc] of linked) all[id] = { mode: 'auth', account: acc, ...app(id) };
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

const OUT_MAX = 4000;
/** Output markers that mean the tunnel is really up (a live process alone proves nothing: these clients exit when they lack root). */
const UP_MARKERS = /Tunnel is up and running|Configured as |Established DTLS|Established TLS|Connected tun|Initialization Sequence Completed/i;
const SETTLE_MS = 4000;   // an early exit inside this window is a failed start (usually: not root)

/** The server host a client config points at (display only: shown next to the code card and the consent dialog). */
function hostOf(adapterId, text) {
  const t = String(text || '');
  const pick = (re) => { const m = re.exec(t); return m ? m[1].trim().slice(0, 120) : ''; };
  if (adapterId === 'openfortivpn') return pick(/^\s*host\s*=\s*(\S+)/m);
  if (adapterId === 'openconnect') return pick(/^\s*server\s*=\s*(\S+)/m) || pick(/^\s*(https?:\/\/\S+|[\w.-]+\.[a-z]{2,}\S*)\s*$/im);
  if (adapterId === 'openvpn') return pick(/^\s*remote\s+(\S+)/m);
  return '';
}
const TEMP_ROOT = 'ao-vpn';
/** At app start: remove copies a crashed run left behind. Only <tmp>/ao-vpn is touched, never anything else in the temp dir. */
function sweepTemp(tmp = os.tmpdir()) { try { fs.rmSync(path.join(tmp, TEMP_ROOT), { recursive: true, force: true }); } catch { /* ignore */ } }
/** The consent hash of a config's text. */
const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const homeShort = (f, home) => (home && f.startsWith(home + path.sep) ? `~${f.slice(home.length)}` : f);

/**
 * Starts `file args` and writes `lines` to its stdin, then closes it. The child keeps running (a VPN daemon) and is kept
 * in `children` so `down` and `status` can see it. The args never carry a secret (callers build them from a config path).
 * Resolves once the child has survived `settleMs`; rejects when it cannot start or exits inside that window (clients that
 * need root exit at once). Its output is only scanned for the "tunnel is up" marker and never kept or logged.
 */
function spawnWithStdin(spawn, file, args, lines, children, key, { settleMs = SETTLE_MS, onEnd = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const base = path.basename(file);
    let child, done = false;
    const fail = (msg) => { if (done) return; done = true; clearTimeout(timer); reject(new Error(msg)); };
    let timer = null;
    try { child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); } catch { return reject(new Error(`${base} could not start`)); }
    child.once('error', () => { children.delete(key); onEnd(); fail(`${base} could not start`); });
    child.once('exit', (code) => {
      if (children.get(key) === child) children.delete(key);
      onEnd();
      fail(`${base} exited (code ${code === null || code === undefined ? 'signal' : code}) before the tunnel came up. It usually needs root: run it with sudo or install a privileged helper`);
    });
    watchUp(child);
    children.set(key, child);
    child.stdin?.on?.('error', () => {});
    try { child.stdin.end(`${lines.join('\n')}\n`); } catch { /* the exit handler reports it */ }
    timer = setTimeout(() => { if (!done) { done = true; resolve(); } }, settleMs);
  });
}
/** Marks `child.tunnelUp` when its output says the tunnel is up. Output is scanned in a bounded window and dropped. */
function watchUp(child) {
  child.tunnelUp = false;
  let tail = '';
  for (const s of [child.stdout, child.stderr]) s?.on?.('data', (d) => { tail = (tail + d).slice(-OUT_MAX); if (UP_MARKERS.test(tail)) child.tunnelUp = true; });
  for (const s of [child.stdout, child.stderr]) s?.on?.('error', () => {});
}

/** Adapters that take the code on stdin. Each is only listed when its binary exists. Profiles are config files. */
function codeAdapters({ spawn = cp.spawn, which, home = os.homedir(), readdir, netMod = net, tmpdir = os.tmpdir(), settleMs = SETTLE_MS, readFile = (f) => fs.readFileSync(f, 'utf8') } = /** @type {any} */ ({})) {
  const children = new Map();
  // alive and said "tunnel up" -> connected; alive without the marker -> connecting; otherwise disconnected
  const status = (id) => async (name) => {
    const c = children.get(`${id}:${name}`);
    if (!c || c.exitCode !== null) return 'disconnected';
    return c.tunnelUp ? 'connected' : 'connecting';
  };
  const down = (id) => async (name) => { const c = children.get(`${id}:${name}`); if (c) { try { c.kill('SIGTERM'); } catch { /* gone */ } children.delete(`${id}:${name}`); } };
  /** openvpn: the files a `config` or `auth-user-pass` line points to are part of what the person approves (read failures count as empty). */
  const includedText = (id, f, text) => {
    if (id !== 'openvpn') return '';
    let out = '';
    for (const m of text.matchAll(/^\s*(?:config|auth-user-pass)\s+(\S+)/gm)) {
      const inc = path.isAbsolute(m[1]) ? m[1] : path.join(path.dirname(f), m[1]);
      try { out += `\0${inc}\0${readFile(inc)}`; } catch { out += `\0${inc}\0`; }
    }
    return out;
  };
  const describe = (id, cfgs) => async (name) => {
    const f = cfgs().get(name); if (!f) return {};
    let text = ''; try { text = readFile(f); } catch { /* unreadable: no host, hash of nothing */ }
    return { config: homeShort(f, home), host: hostOf(id, text), hash: hashOf(text + includedText(id, f, text)) };;
  };
  const list = /** @type {any} */ ([]);
  /**
   * Reads the config ONCE, checks it still matches the text the person approved (`expected`, when known) and writes a private copy
   * (dir 0700, file 0600). The client starts from that copy, so a swap of the original after the prompt cannot change what runs.
   * Relative paths inside the config are resolved by openvpn through --cd; other clients need absolute paths.
   */
  // Every private copy lives under ONE app-owned root (<tmp>/ao-vpn, 0700); killAll and the start-up sweep remove it synchronously.
  const root = path.join(tmpdir, TEMP_ROOT);
  const liveDirs = new Set();
  const tempDir = (prefix) => {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 }); fs.chmodSync(root, 0o700);
    const d = fs.mkdtempSync(path.join(root, prefix)); fs.chmodSync(d, 0o700); liveDirs.add(d); return d;
  };
  const dropDir = (d) => { liveDirs.delete(d); try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } };
  const pin = (f, expected, id = '') => {
    let text; try { text = readFile(f); } catch { throw new Error('the config must be readable by your user (a root-only file cannot be used: copy it to your own config folder)'); }
    if (expected && hashOf(text + includedText(id, f, text)) !== expected) throw new Error('the config changed after you approved it; run the command again');
    const dir = tempDir('ao-cfg-');
    const file = path.join(dir, path.basename(f));
    fs.writeFileSync(file, text, { mode: 0o600 });
    return { file, text, cleanup: () => dropDir(dir) };
  };
  /** Stops every child this app started (before-quit): a VPN daemon must not outlive the app that was asked to run it. */
  list.killAll = () => { for (const [k, c] of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } children.delete(k); } for (const d of [...liveDirs]) dropDir(d); };

  // FortiGate. `openfortivpn -c <config>` asks for the one-time password on its stdin when stdin is not a terminal.
  const fort = which('openfortivpn');
  if (fort) {
    const cfgs = () => configsIn([path.join(home, '.config', 'openfortivpn'), '/etc/openfortivpn'], ['.conf', 'config'], readdir);
    const upWith = async (name, code, expected) => {
      const f = cfgs().get(name); if (!f) throw new Error('no such openfortivpn config');
      const pinned = pin(f, expected);
      try { await spawnWithStdin(spawn, fort, ['-c', pinned.file], code ? [code] : [], children, `openfortivpn:${name}`, { settleMs, onEnd: pinned.cleanup }); } catch (e) { pinned.cleanup(); throw e; }
    };
    list.push({ id: 'openfortivpn', acceptsCode: true, available: () => true, list: async () => [...cfgs().keys()], status: status('openfortivpn'), describe: describe('openfortivpn', cfgs),
      up: async (name, o) => upWith(name, null, o && o.hash), upWithCode: (name, code, h) => upWith(name, code, h), down: down('openfortivpn') });
  }
  // OpenConnect: `--passwd-on-stdin` reads the answer to the FIRST prompt from stdin. We write the code as that one line, so this
  // fits servers whose only prompt is the one-time code (certificate or saved-password login). A server that asks for a password
  // first then the code is not supported: we never hold the password, so such a profile will fail to log in.
  const oc = which('openconnect');
  if (oc) {
    const cfgs = () => configsIn([path.join(home, '.config', 'openconnect')], ['.conf'], readdir);
    const upWith = async (name, code, expected) => {
      const f = cfgs().get(name); if (!f) throw new Error('no such openconnect config');
      const pinned = pin(f, expected);
      try { await spawnWithStdin(spawn, oc, ['--config', pinned.file, ...(code ? ['--passwd-on-stdin'] : [])], code ? [code] : [], children, `openconnect:${name}`, { settleMs, onEnd: pinned.cleanup }); } catch (e) { pinned.cleanup(); throw e; }
    };
    list.push({ id: 'openconnect', acceptsCode: true, available: () => true, list: async () => [...cfgs().keys()], status: status('openconnect'), describe: describe('openconnect', cfgs),
      up: (name, o) => upWith(name, null, o && o.hash), upWithCode: (name, code, h) => upWith(name, code, h), down: down('openconnect') });
  }
  // OpenVPN: the code is answered over the management interface (a unix socket in a private temp dir), not argv.
  const ov = which('openvpn');
  if (ov) {
    const cfgs = () => configsIn([path.join(home, '.config', 'openvpn'), '/opt/homebrew/etc/openvpn', '/usr/local/etc/openvpn'], ['.ovpn'], readdir);
    const upWith = async (name, code, expected, o = /** @type {{ append?: boolean, pass?: string, answer?: boolean }} */ ({})) => {
      const f = cfgs().get(name); if (!f) throw new Error('no such openvpn config');
      const pinned = pin(f, expected, 'openvpn');
      const dir = tempDir('ao-ovpn-');
      const sock = path.join(dir, 'm.sock');
      const key = `openvpn:${name}`;
      const cleanup = () => { pinned.cleanup(); dropDir(dir); };
      let child;
      try { child = spawn(ov, ['--cd', path.dirname(f), '--config', pinned.file, '--management', sock, 'unix', '--management-query-passwords', '--management-hold'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch { cleanup(); throw new Error('openvpn could not start'); }
      watchUp(child);
      children.set(key, child);
      let failed = '';
      child.once('error', () => { failed = 'openvpn could not start'; children.delete(key); cleanup(); });
      child.once('exit', (c) => { if (!failed) failed = `openvpn exited (code ${c === null || c === undefined ? 'signal' : c}) before the tunnel came up. It usually needs root: run it with sudo or install a privileged helper`; if (children.get(key) === child) children.delete(key); cleanup(); });
      // Always release the management hold, with or without a code: otherwise openvpn waits for it forever.
      let creds = {}; try { creds = authUserPass(f, (x) => (x === f ? pinned.text : readFile(x))); } catch { /* none */ }
      if (o.pass) creds = { ...creds, pass: o.pass };   // a password the app keeps itself wins over the config's file
      try { await feedManagement(netMod, sock, o.answer || code ? String(code || '') : null, { append: Boolean(o.append), creds, failed: () => failed }); } catch (e) { try { child.kill('SIGTERM'); } catch { /* gone */ } children.delete(key); cleanup(); throw new Error(failed || e.message); }
      if (failed) throw new Error(failed);
    };
    list.push({ id: 'openvpn', acceptsCode: true, available: () => true, list: async () => [...cfgs().keys()], status: status('openvpn'), describe: describe('openvpn', cfgs),
      up: (name, o) => upWith(name, null, o && o.hash), upWithCode: (name, code, h, o) => upWith(name, code, h, o), down: down('openvpn') });
  }
  return list;
}

/** `auth-user-pass <file>` of an ovpn config -> { user, pass } read from that file (the person's own, local), or {}. */
function authUserPass(cfgFile, readFile) {
  const text = readFile(cfgFile);
  const m = /^\s*auth-user-pass\s+(\S+)/m.exec(text);
  if (!m) return {};
  const f = path.isAbsolute(m[1]) ? m[1] : path.join(path.dirname(cfgFile), m[1]);
  const [user, pass] = String(readFile(f)).split(/\r?\n/);
  return user ? { user, pass: pass || '' } : {};
}
const q = (v) => `"${String(v).replace(/[\\"]/g, '\\$&').replace(/[\r\n]/g, '')}"`;   // management-interface quoting

/**
 * Waits for the management socket and releases the hold. With a `code` it also answers the first credential request:
 * static-challenge profiles get `SCRV1:<b64 password>:<b64 code>` (the OpenVPN protocol for a password plus a one-time code),
 * the username comes from the config's own auth-user-pass file (never invented), other profiles take the code as the password.
 */
async function feedManagement(netMod, sock, code, { append = false, creds = /** @type {{user?: string, pass?: string}} */ ({}), failed = /** @type {() => string} */ (() => ''), tries = 40 } = {}) {
  let conn = null;
  for (let i = 0; i < tries && !conn; i++) {
    if (failed()) throw new Error(failed());
    conn = await new Promise((res) => { const c = netMod.createConnection(sock); c.once('connect', () => res(c)); c.once('error', () => res(null)); });
    if (!conn) await sleep(100);
  }
  if (!conn) throw new Error('openvpn management interface did not come up');
  await new Promise((resolve) => {
    let buf = ''; let sent = false;
    const finish = () => { clearTimeout(t); conn.destroy(); resolve(); };
    const t = setTimeout(finish, 30000);
    conn.on('close', finish); conn.on('error', finish);
    conn.write('hold release\n');
    if (code === null) { setTimeout(finish, 300); return; }
    conn.on('data', (d) => {
      buf += d;
      const m = /Need '([^']+)' (username\/password|password)([^\n]*)/i.exec(buf);
      if (!m || sent) return;
      sent = true;
      const isUserPass = /username\/password/i.test(m[2]);
      const staticChallenge = /\bSC:/.test(m[3]);
      const b64 = (v) => Buffer.from(String(v)).toString('base64');
      const out = [];
      if (isUserPass) out.push(`username ${q(m[1])} ${q(creds.user || '')}`);
      // append: the saved password followed directly by the code, as one password (built here, in memory only)
      out.push(`password ${q(m[1])} ${q(append ? `${creds.pass || ''}${code}` : staticChallenge ? `SCRV1:${b64(creds.pass || '')}:${b64(code)}` : code)}`);
      conn.write(`${out.join('\n')}\n`);
      setTimeout(finish, 500);
    });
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
  const newId = deps.newId || (() => crypto.randomBytes(8).toString('hex'));
  const notify = () => { try { deps.onChange?.(); } catch { /* a sink must not break the ask */ } };
  const end = (id, v) => {
    const p = pending.get(id); if (!p) return false;
    pending.delete(id); ct(p.timer); ct(p.shownTimer);
    notify();
    deps.send('vpn:codeDone', { id });
    try { deps.closeNative?.(id); } catch { /* window gone */ }
    p.resolve(v); return true;
  };
  return {
    askCode({ profile, tab, info = /** @type {{host?: string, config?: string}} */ ({}), kind = 'code', canRemember = false }) {
      const id = newId();
      return new Promise((resolve) => {
        const timer = tm(() => end(id, { status: 'timeout' }), deps.timeoutMs || ASK_MS);
        const req = { id, kind: kind === 'password' ? 'password' : 'code', canRemember: kind === 'password' && canRemember === true, tab: String(tab || ''), profile: String(profile.name).slice(0, 64), profileId: profile.id, host: String(info.host || '').slice(0, 120), config: String(info.config || '').slice(0, 200), expiresAt: Date.now() + (deps.timeoutMs || ASK_MS) };
        const p = { resolve, timer, shownTimer: null, shown: false, req };
        pending.set(id, p);
        deps.send('vpn:codeRequest', req);
        notify();   // the phone shows the same request
        p.shownTimer = tm(() => { if (pending.get(id) && !p.shown && deps.native) Promise.resolve(deps.native(req)).catch(() => end(id, { status: 'cancelled' })); }, deps.shownMs || SHOWN_MS);
      });
    },
    /** A chat drew the card for this request. */
    shown(id) { const p = pending.get(String(id)); if (p) p.shown = true; return Boolean(p); },
    /** The person typed the code. Returns false for a malformed code (the card stays) or an unknown request. */
    submit(id, code, remember = false) {
      const p = pending.get(String(id));
      if (!p || typeof code !== 'string') return false;
      if (p.req.kind === 'password' ? !AUTH.validPassword(code) : !CODE_RE.test(code)) return false;
      return end(String(id), p.req.canRemember && remember === true ? { status: 'ok', code, remember: true } : { status: 'ok', code });
    },
    cancel(id) { return end(String(id), { status: 'cancelled' }); },
    open: () => [...pending.values()].map((p) => p.req),
  };
}

/** The open requests as a phone may see them: id, profile name, kind and expiry. Never a code, host or config path. */
function phoneVpnAsks(open, now = Date.now()) {
  return open.filter((r) => r.expiresAt > now).slice(0, 8).map((r) => ({ id: r.id, profile: r.profile, kind: r.kind, expiresAt: r.expiresAt }));
}

/**
 * A phone typed the code for request `id`. One-shot: the request is answered through the same broker path as the Mac's own card
 * (which also closes the card and the native window). Returns 'ok' | 'request-gone' (unknown, answered already or expired) | 'failed' (malformed).
 * The code is passed on and never logged, stored or returned.
 */
function submitFromPhone(broker, id, code, now = Date.now()) {
  const req = broker.open().find((r) => r.id === String(id));
  if (!req || req.expiresAt <= now) return 'request-gone';
  return broker.submit(req.id, code, false) ? 'ok' : 'failed';
}

/** A phone cancels one open request: one-shot and id-checked, like submitFromPhone. Returns 'ok' | 'request-gone'. */
function cancelFromPhone(broker, id, now = Date.now()) {
  const req = broker.open().find((r) => r.id === String(id));
  if (!req || req.expiresAt <= now) return 'request-gone';
  return broker.cancel(req.id) ? 'ok' : 'request-gone';
}

/** True when `sender` is one of the allowed web contents (a request from any other frame or window is ignored). */
const senderAllowed = (sender, allowed) => Boolean(sender) && allowed.some((w) => w && w === sender);

/** After a client started: report "connected" only once the tunnel is really up; "disconnected" (the client died) is an error. */
async function settle(p, deps, say) {
  const slp = deps.sleep || sleep, now = deps.now || Date.now;
  const until = now() + (deps.connectWaitMs === undefined ? 20000 : deps.connectWaitMs);
  for (;;) {
    const st = await deps.vpn.status(p).catch(() => 'unknown');
    if (st === 'connected') return say('connected');
    if (st === 'disconnected') return { ok: false, error: `${p.id}: the client stopped before the tunnel came up (it may need root)` };
    if (now() >= until) return say('connecting');
    await slp(deps.pollMs || 1000);
  }
}

// ---- the up flow with MFA (pure; used by runCommand)

const FORTICLIENT_WAIT = 'waiting for you to enter the code in FortiClient';
const GP_WAIT = 'needs-login: waiting for you to finish the GlobalProtect sign-in';
/**
 * Brings a profile up. deps: { vpn, adapter caps via vpn.adapterOf, getMfa() -> raw, broker, tab, sleep, now, waitMs, pollMs }.
 * Returns { ok, text } | { ok:false, error }. The text is only ever "connected", "connecting", "cancelled" or "timeout" plus the id.
 */
async function upWithMfa(p, deps, info = {}) {
  const mfa = modeOf(deps.getMfa(), p.id);
  const a = deps.vpn.adapterOf(p);
  const say = (s) => ({ ok: true, text: `${p.id}: ${s}` });
  // One per-profile auth mode (vpn-auth.js) for GlobalProtect and OpenVPN: saved | password | password-otp | otp.
  const authMode = deps.authMode ? deps.authMode(p.id) : 'saved';
  const needsCode = authMode === 'password-otp' || authMode === 'otp' || (authMode === 'saved' && mfa.mode !== 'none');
  if (a && a.acceptsCode && (needsCode || authMode === 'password')) {
    let code = '', pass = '', usedPw = false;
    try {
      if (authMode === 'password' || authMode === 'password-otp') {
        const g = await AUTH.obtainPassword(p, { broker: deps.broker, tab: deps.tab, secrets: deps.secrets }, info);
        if (!g.ok) return g;
        pass = g.pw;
      } else if (mfa.append && deps.getPassword) pass = (await deps.getPassword(p.id)) || '';   // legacy flag, kept for old callers
      if (needsCode) {
        if (mfa.mode === 'auth') {
          code = await deps.vpn.codeFor(p);
          if (!code) return { ok: false, error: `no authenticator account is linked to '${p.name}'` };
        } else {
          const r = await deps.broker.askCode({ profile: p, tab: deps.tab, info });
          if (r.status !== 'ok') return { ok: false, error: `${p.id}: ${r.status}` };
          code = r.code;
        }
      }
      // password / password-otp: the password (plus the code) is ONE password, joined in memory only
      const append = authMode === 'password' || authMode === 'password-otp' || Boolean(mfa.append);
      usedPw = Boolean(pass);
      await a.upWithCode(p.name, code, info.hash || '', { append, pass, answer: true });
    } finally { code = ''; pass = ''; }
    const res = await settle(p, deps, say);
    if (!res.ok && usedPw && deps.secrets) await AUTH.forget(p, { secrets: deps.secrets });   // the client stopped: the remembered password was probably wrong
    return res;
  }
  await deps.vpn.up(p, { hash: info.hash || '' });
  if (a && a.acceptsCode) return await settle(p, deps, say);   // a code-capable client started without a code (mode none)
  // GlobalProtect asked for a password / code: the person is asked in the secure card, the secret goes to stdin of the filler.
  // Mode "saved" with a login form on screen means the client kept no password: fall back to asking for it.
  if (a && a.acceptsLogin && a.loginKind() === 'password') {
    const r = await AUTH.login(p, authMode === 'saved' ? 'password' : authMode, a, { broker: deps.broker, tab: deps.tab, secrets: deps.secrets, otpFor: deps.vpn.codeFor ? (q) => deps.vpn.codeFor(q) : null }, info);
    if (!r.ok) return r;
    const slp = deps.sleep || sleep, now = deps.now || Date.now, until = now() + (deps.connectWaitMs === undefined ? 30000 : deps.connectWaitMs);
    for (;;) {
      if (await deps.vpn.status(p).catch(() => 'unknown') === 'connected') return say('connected');
      if (now() >= until) { if (deps.secrets) await AUTH.forget(p, { secrets: deps.secrets }); return { ok: false, error: `${p.id}: needs-login: GlobalProtect did not connect (wrong password or code?)` }; }
      await slp(deps.pollMs || 1000);
    }
  }
  // FortiClient-managed (scutil) profiles: the OS client prompts for its own token; we only wait for the result.
  if (a && (a.id === 'scutil' || a.id === 'forticlient' || a.id === 'globalprotect') && mfa.mode !== 'none') {
    const slp = deps.sleep || sleep, now = deps.now || Date.now;
    const wait = a.id === 'globalprotect' ? GP_WAIT : FORTICLIENT_WAIT;
    const until = now() + (deps.waitMs || ASK_MS);
    for (;;) {
      if (await deps.vpn.status(p).catch(() => 'unknown') === 'connected') return { ok: true, text: `${p.id}: ${wait}\n${p.id}: connected` };
      if (now() >= until) return { ok: false, error: `${p.id}: ${wait}\n${p.id}: timeout` };
      await slp(deps.pollMs || 2000);
    }
  }
  return say(await deps.vpn.status(p).catch(() => 'unknown'));
}

module.exports = { sweepTemp, TEMP_ROOT, senderAllowed, hashOf, UP_MARKERS, hostOf, authUserPass, syncLink, MODES, CODE_RE, ASK_MS, FORTICLIENT_WAIT, normalizeMfa, modeOf, withMode, codeAdapters, configsIn, feedManagement, spawnWithStdin, createCodeBroker, phoneVpnAsks, submitFromPhone, cancelFromPhone, upWithMfa };
