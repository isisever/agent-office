'use strict';
// VPN connect with one-time consent (contract v3.x, phase 1). Pure + injectable (no Electron; tested with node --test).
//
// Adapters share one interface: { id, available(), list() -> [name], status(name) -> 'connected'|'connecting'|'disconnected'|'unknown',
// up(name), down(name) }. Commands run with execFile and argument arrays, never through a shell, and a profile name is
// only ever passed on after it was found in the adapter's own list. The VPN clients keep their credentials; nothing here
// reads, prints or stores one.
//
// Consent: one approval per profile (`adapter:name`), persisted by main.js in state.json (`vpnConsent`), revocable.
// Only `up` needs it; list, status and down never connect anything.
const cp = require('node:child_process');
const fs = require('node:fs');

const EXEC_MS = 30000;
const NAME_MAX = 200;

/** Promise wrapper over an execFile-style function. Rejects with a short message (never the argument list). */
function run(execFile, file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: EXEC_MS, windowsHide: true, maxBuffer: 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const why = String(stderr || err.message || err).trim().split('\n')[0].slice(0, 160);
        return reject(new Error(`${file} failed: ${why}`));
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
const lines = (s) => String(s || '').split(/\r?\n/);
const cleanName = (s) => String(s || '').trim().slice(0, NAME_MAX);

// ---- macOS: scutil --nc

/** `scutil --nc list` → [{ name, uuid, state }]. Lines: `* (Disconnected) <UUID> PPP --> L2TP "Work" [VPN:com.apple.ppp.l2tp]`. */
function parseScutilList(out) {
  const items = [];
  for (const l of lines(out)) {
    const m = /\(([^)]*)\)\s+([0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12})\s+.*?"([^"]+)"/.exec(l);
    if (m) items.push({ name: cleanName(m[3]), uuid: m[2], state: normalizeState(m[1]), forti: /com\.fortinet\.forticlient/i.test(l) });
  }
  return items;
}
function normalizeState(s) {
  const v = String(s || '').trim().toLowerCase();
  if (v === 'connected') return 'connected';
  if (v === 'connecting' || v === 'reasserting') return 'connecting';
  if (v === 'disconnected' || v === 'disconnecting' || v === 'invalid') return 'disconnected';
  return 'unknown';
}
/** `scutil --nc status <name>`: the first line is the state. */
function parseScutilStatus(out) { return normalizeState(lines(out)[0]); }

function scutilAdapter(execFile) {
  const nc = (...a) => run(execFile, '/usr/sbin/scutil', ['--nc', ...a]);
  return {
    id: 'scutil',
    available: () => true,
    // FortiClient's Network Extension service is owned by the forticlient adapter (same scutil calls, FortiClient-aware up).
    list: async () => parseScutilList((await nc('list')).stdout).filter((x) => !x.forti).map((x) => x.name),
    status: async (name) => parseScutilStatus((await nc('status', name)).stdout),
    up: async (name) => { await nc('start', name); },
    down: async (name) => { await nc('stop', name); },
  };
}

/**
 * FortiClient on macOS registers a Network Extension VPN service (`com.fortinet.forticlient.macos.vpn`), so it is driven
 * with `scutil --nc` like a built-in VPN: no UI scripting, no credential handled here (FortiClient keeps its saved login;
 * a token/SSO prompt, if the gateway wants one, is shown by FortiClient itself and the up flow waits for the result).
 * `up` fails loudly when the service stays disconnected, instead of leaving the person to guess.
 */
function forticlientAdapter(execFile, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), settleMs = 1500, tries = 30 } = {}) {
  const nc = (...a) => run(execFile, '/usr/sbin/scutil', ['--nc', ...a]);
  return {
    id: 'forticlient',
    available: () => true,
    list: async () => parseScutilList((await nc('list')).stdout).filter((x) => x.forti).map((x) => x.name),
    status: async (name) => parseScutilStatus((await nc('status', name)).stdout),
    up: async (name) => {
      const known = parseScutilList((await nc('list')).stdout).find((x) => x.forti && x.name === name);
      if (!known) throw new Error('FortiClient VPN service not found');
      if (known.state === 'connected') return;
      if (known.state !== 'connecting') await nc('start', name);
      let last = 'unknown';
      for (let i = 0; i < tries; i++) {
        await sleep(settleMs);
        last = parseScutilStatus((await nc('status', name)).stdout);
        if (last === 'connected') return;
        if (last === 'disconnected') throw new Error('FortiClient did not start the tunnel; connect once in FortiClient with "Save Password" enabled, then retry');
      }
      throw new Error(`FortiClient is still ${last === 'connecting' ? 'connecting' : last} after ${Math.round(tries * settleMs / 1000)}s (waiting for a login prompt or token in FortiClient?); not connected`);
    },
    down: async (name) => { await nc('stop', name); },
  };
}

// ---- Windows: rasdial

/** The VPN entries of the RAS phonebook, one name per line (from Get-VpnConnection). */
function parseRasList(out) { return lines(out).map(cleanName).filter(Boolean); }
/** `rasdial` with no arguments: "Connected to\r\nName\r\nCommand completed successfully." or "No connections". */
function parseRasdialStatus(out, name) {
  const l = lines(out).map((x) => x.trim());
  const i = l.findIndex((x) => /^connected to/i.test(x));
  if (i < 0) return 'disconnected';
  const connected = l.slice(i + 1).filter((x) => x && !/^command completed/i.test(x));
  return connected.some((x) => x.toLowerCase() === String(name).toLowerCase()) ? 'connected' : 'disconnected';
}
function rasdialAdapter(execFile) {
  return {
    id: 'rasdial',
    available: () => true,
    list: async () => parseRasList((await run(execFile, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-VpnConnection | ForEach-Object { $_.Name }'])).stdout),
    status: async (name) => parseRasdialStatus((await run(execFile, 'rasdial', [])).stdout, name),
    up: async (name) => { await run(execFile, 'rasdial', [name]); },
    down: async (name) => { await run(execFile, 'rasdial', [name, '/disconnect']); },
  };
}

// ---- CLIs on PATH: wg-quick, tailscale

const WG_DIRS = ['/etc/wireguard', '/opt/homebrew/etc/wireguard', '/usr/local/etc/wireguard'];
function wgAdapter(execFile, { readdir = (d) => fs.readdirSync(d), which }) {   // readdir is optional
  const active = async () => { try { return String((await run(execFile, which('wg'), ['show', 'interfaces'])).stdout).split(/\s+/).filter(Boolean); } catch { return []; } };
  return {
    id: 'wg-quick',
    available: () => Boolean(which('wg-quick')),
    list: async () => {
      const names = new Set(await active());
      for (const d of WG_DIRS) try { for (const f of readdir(d)) if (/^[A-Za-z0-9_=+.-]{1,15}\.conf$/.test(f)) names.add(f.slice(0, -5)); } catch { /* not there */ }
      return [...names];
    },
    status: async (name) => ((await active()).includes(name) ? 'connected' : 'disconnected'),
    up: async (name) => { await run(execFile, which('wg-quick'), ['up', name]); },
    down: async (name) => { await run(execFile, which('wg-quick'), ['down', name]); },
  };
}
const TAILSCALE = 'tailscale';
function parseTailscaleStatus(out) {
  let j; try { j = JSON.parse(out); } catch { return 'unknown'; }
  const s = String(j?.BackendState || '');
  if (s === 'Running') return 'connected';
  if (s === 'Starting') return 'connecting';
  return s ? 'disconnected' : 'unknown';
}
function tailscaleAdapter(execFile, { which }) {
  const bin = () => which('tailscale');
  return {
    id: 'tailscale',
    available: () => Boolean(bin()),
    list: async () => [TAILSCALE],
    status: async () => parseTailscaleStatus((await run(execFile, bin(), ['status', '--json'])).stdout),
    up: async () => { await run(execFile, bin(), ['up']); },
    down: async () => { await run(execFile, bin(), ['down']); },
  };
}

/** First executable named `bin` on PATH (null when none). */
function whichIn(bin, env = process.env, platform = process.platform, exists = (f) => fs.existsSync(f)) {
  const sep = platform === 'win32' ? ';' : ':';
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = [...String(env.PATH || '').split(sep), ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [])].filter(Boolean);
  for (const d of dirs) for (const e of exts) { const f = `${d}${platform === 'win32' ? '\\' : '/'}${bin}${e}`; if (exists(f)) return f; }
  return null;
}

/** All adapters usable on this platform. */
/** @param {{ execFile?: any, platform?: string, which?: (b: string) => string | null, readdir?: (d: string) => string[] }} [o] */
function adaptersFor({ execFile = cp.execFile, platform = process.platform, which = (b) => whichIn(b), readdir } = {}) {
  const list = [];
  if (platform === 'darwin') list.push(scutilAdapter(execFile), forticlientAdapter(execFile));
  if (platform === 'win32') list.push(rasdialAdapter(execFile));
  for (const a of [wgAdapter(execFile, { readdir, which }), tailscaleAdapter(execFile, { which })]) if (a.available()) list.push(a);
  return list;
}

/**
 * The facade: profiles are { id: '<adapter>:<name>', adapter, name }. A request names a profile by id or by plain name
 * (when only one adapter has it). Anything not in an adapter's own list is refused before a command is built.
 */
function createVpn(/** @type {any} */ opts = {}) {
  const adapters = opts.adapters || [...adaptersFor(opts), ...(opts.extraAdapters || [])];
  async function list() {
    const out = [];
    for (const a of adapters) {
      let names = [];
      try { names = await a.list(); } catch { names = []; }
      for (const name of names) out.push({ id: `${a.id}:${name}`, adapter: a.id, name });
    }
    return out;
  }
  async function resolve(ref) {
    const want = cleanName(ref);
    if (!want) throw new Error('no profile given');
    const all = await list();
    const exact = all.filter((p) => p.id === want);
    const hits = exact.length ? exact : all.filter((p) => p.name.toLowerCase() === want.toLowerCase());
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new Error(`"${want}" matches more than one VPN (${hits.map((p) => p.id).join(', ')}); use the full id`);
    throw new Error(`"${want}" is not a known VPN profile. Available: ${all.map((p) => p.id).join(', ') || '(none)'}`);
  }
  const adapterOf = (p) => adapters.find((a) => a.id === p.adapter);
  return {
    list,
    resolve,
    adapterOf,
    status: async (profile) => adapterOf(profile).status(profile.name),
    /** What the person must see before approving: config path, server host and a hash of the config (consent is bound to it). */
    describe: async (profile) => { const a = adapterOf(profile); try { return (a && a.describe ? await a.describe(profile.name) : null) || {}; } catch { return {}; } },
    up: async (profile, opts) => { await adapterOf(profile).up(profile.name, opts); },
    down: async (profile) => { await adapterOf(profile).down(profile.name); },
    /** The one-time code of the authenticator account linked to this profile, or null (for phase-2 CLI adapters). */
    codeFor: async (profile) => (opts.authenticator ? opts.authenticator.codeFor(profile.id) : null),
  };
}

// ---- consent (pure)

/** The stored consent list → a sorted list of unique entries: `<profile id>` or `<profile id>#<config hash>`. */
function normalizeConsent(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x) => typeof x === 'string' && x.trim() && x.length <= NAME_MAX + 90).map((x) => x.trim()))].sort();
}
/** The profile id of a consent entry (the hash part, when present, is the last `#` segment). */
const idOf = (entry) => { const i = entry.lastIndexOf('#'); return i > 0 && /^[0-9a-f]{16,64}$/.test(entry.slice(i + 1)) ? entry.slice(0, i) : entry; };
/** Profile ids only (what lists and the settings pane show). */
const consentIds = (consent) => [...new Set(normalizeConsent(consent).map(idOf))].sort();
/**
 * Pure decision: 'allow' (run it), or 'ask' (one-time approval first). `up` and `down` both need consent. A profile with a config
 * file is approved for that exact config (hash); a changed config means asking again. `hash` is '' for profiles without a file.
 */
function decide({ consent, profileId, action, hash = '' }) {
  if (action !== 'up' && action !== 'down') return 'allow';
  // 1.1.7 stored FortiClient consent as `scutil:<name>`; the profile is now `forticlient:<name>`
  const entries = normalizeConsent(consent).map((e) => (e.startsWith('scutil:') && profileId.startsWith('forticlient:') && e.slice(7) === profileId.slice(12) ? profileId : e));
  return entries.includes(hash ? `${profileId}#${hash}` : profileId) ? 'allow' : 'ask';
}
const grant = (consent, profileId, hash = '') => normalizeConsent([...normalizeConsent(consent).filter((x) => idOf(x) !== profileId), hash ? `${profileId}#${hash}` : profileId]);
const revoke = (consent, profileId) => normalizeConsent(consent).filter((x) => idOf(x) !== profileId);

// ---- the ao-vpn command (runs in the app; the CLI is a thin client of it)

const ACTIONS = new Set(['status', 'list', 'up', 'down']);
const ASK_TIMEOUT_MS = 120000;
/**
 * deps: { vpn, getConsent() -> [id], setConsent([id]), ask(profile) -> Promise<boolean> }.
 * Returns { ok, text } or { ok:false, error }. Nothing here prints a credential (there is none to print).
 */
async function runCommand({ action, profile } = /** @type {{ action?: string, profile?: string }} */ ({}), deps) {
  if (!ACTIONS.has(action)) return { ok: false, error: 'usage: ao-vpn status|list|up <profile>|down <profile>' };
  try {
    if (action === 'list') {
      const consent = consentIds(deps.getConsent());
      const all = await deps.vpn.list();
      return { ok: true, text: all.length ? all.map((p) => `${p.id}${consent.includes(p.id) ? '  (allowed)' : ''}`).join('\n') : 'no VPN profiles found' };
    }
    if (action === 'status' && !profile) {
      const rows = [];
      for (const p of await deps.vpn.list()) rows.push(`${p.id}: ${await deps.vpn.status(p).catch(() => 'unknown')}`);
      return { ok: true, text: rows.join('\n') || 'no VPN profiles found' };
    }
    const p = await deps.vpn.resolve(profile);
    if (action === 'status') return { ok: true, text: `${p.id}: ${await deps.vpn.status(p)}` };
    const info = (deps.vpn.describe ? await deps.vpn.describe(p) : null) || {};
    if (decide({ consent: deps.getConsent(), profileId: p.id, action, hash: info.hash || '' }) === 'ask') {
      // No answer in time counts as "no" (the dialog must not wait forever behind a long-gone CLI call).
      let timer; const a = await Promise.race([deps.ask(p, info), new Promise((r) => { timer = setTimeout(() => r(false), deps.askTimeoutMs || ASK_TIMEOUT_MS); })]);
      clearTimeout(timer);   // true | false | { allow, mode } (the first-consent dialog may also pick the MFA mode)
      if (!(a === true || (a && a.allow))) return { ok: false, error: `the person did not allow agents to connect VPN '${p.name}'` };
      if (a && a.mode && deps.setMfaMode) deps.setMfaMode(p.id, a.mode);
      deps.setConsent(grant(deps.getConsent(), p.id, info.hash || ''));
    }
    if (action === 'up' && deps.mfa) return await deps.mfa(p, info);   // vpn-mfa.js upWithMfa: ask-for-code / authenticator / FortiClient wait
    if (action === 'up') { await deps.vpn.up(p, { hash: info.hash || '' }); return { ok: true, text: `${p.id}: connecting (${await deps.vpn.status(p).catch(() => 'unknown')})` }; }
    await deps.vpn.down(p);
    return { ok: true, text: `${p.id}: disconnecting` };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  }
}

module.exports = {
  run, parseScutilList, parseScutilStatus, parseRasList, parseRasdialStatus, parseTailscaleStatus, whichIn,
  scutilAdapter, forticlientAdapter, rasdialAdapter, wgAdapter, tailscaleAdapter, adaptersFor, createVpn,
  normalizeConsent, consentIds, idOf, decide, grant, revoke, runCommand, ACTIONS,
};
