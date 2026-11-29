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
const screenLock = require('./screen-lock');

const EXEC_MS = 30000;
const NAME_MAX = 200;
const UI_MS = 120000;   // the first osascript run waits for the Automation / Accessibility prompt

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

/** The FortiClient VPN profile names (keys of Profiles in vpn.plist). Only the names are read: the file also holds
 *  encrypted credentials and server settings, which are never extracted, parsed or logged. */
const FORTI_CONF = '/Library/Application Support/Fortinet/FortiClient/conf/vpn.plist';
function parseFortiProfiles(json) {
  let o; try { o = JSON.parse(json); } catch { return []; }
  return Object.keys(o && typeof o === 'object' ? o : {}).map(cleanName).filter(Boolean).sort((a, b) => a.localeCompare(b));
}

/** Profile name -> [server hosts] from the same JSON. Only the Server field is read (host part, no port, no scheme). */
function parseFortiServers(json) {
  let o; try { o = JSON.parse(json); } catch { return {}; }
  const out = {};
  for (const [name, v] of Object.entries(o && typeof o === 'object' ? o : {})) {
    const raw = v && typeof v === 'object' && typeof v.Server === 'string' ? v.Server : '';
    out[cleanName(name)] = raw.split(/[;,\s]+/).map((h) => h.replace(/^[a-z]+:\/\//i, '').replace(/[/:].*$/, '').toLowerCase()).filter((h) => h.length > 2);
  }
  return out;
}
/** The one profile whose server host appears in the service text; null when none or several do (cannot tell). */
function activeFortiProfile(servers, text) {
  const t = String(text || '').toLowerCase();
  const hit = Object.keys(servers).filter((n) => servers[n].some((h) => t.includes(h)));
  return hit.length === 1 ? hit[0] : null;
}
/** Consent / MFA ids from 1.1.7 that named FortiClient's shared service instead of a profile. */
const STALE_IDS = new Set(['forticlient:VPN', 'scutil:VPN']);
const pruneStaleConsent = (list) => normalizeConsent(list).filter((x) => !STALE_IDS.has(idOf(x)));
const pruneStaleMfa = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k]) => !STALE_IDS.has(k)));

/**
 * System Events script that drives the FortiClient window (its web UI is exposed through AXManualAccessibility).
 * argv: action ('titles' | 'connect' | 'disconnect') and an argument. 'titles' prints the selected title, then every popup item title
 * (one per line). 'connect' takes the 1-based popup index to select (0 keeps the current one). The profile name never reaches the
 * script: names are matched in JS (Unicode-normalized), so the script only ever sees an index.
 * Needs the Accessibility permission for the calling app. No credential is typed: FortiClient uses its saved login.
 */
const FORTI_UI_SCRIPT = [
  'on run argv',
  '  set act to item 1 of argv',
  '  set arg to item 2 of argv',
  '  tell application "FortiClient"',
  '    reopen',
  '    activate',
  '  end tell',
  '  tell application "System Events"',
  '    repeat 20 times',
  '      if exists process "FortiClient" then exit repeat',
  '      delay 0.5',
  '    end repeat',
  '    tell process "FortiClient"',
  '      try',
  '        set value of attribute "AXManualAccessibility" to true',
  '      end try',
  '      repeat 20 times',
  '        if (count of windows) > 0 then exit repeat',
  '        delay 0.5',
  '      end repeat',
  '      if (count of windows) is 0 then error "FortiClient window not available"',
  '      try',
  '        set miniaturized of window 1 to false',
  '      end try',
  '      delay 1',
  '      set els to entire contents of group 1 of window 1',
  '      if act is "disconnect" then',
  '        repeat with e in els',
  '          try',
  '            if role of e is "AXButton" and name of e is "Disconnect" then',
  '              click e',
  '              return "ok"',
  '            end if',
  '          end try',
  '        end repeat',
  '        error "FortiClient has no Disconnect button (not connected in the app)"',
  '      end if',
  '      set pop to missing value',
  '      repeat with e in els',
  '        try',
  '          if role of e is "AXPopUpButton" and name of e is "VPN Name" then',
  '            set pop to e',
  '            exit repeat',
  '          end if',
  '        end try',
  '      end repeat',
  '      if pop is missing value then error "FortiClient VPN Name selector not found (already connected or on another page)"',
  '      if act is "titles" then',
  '        set out to (value of pop as text)',
  '        click pop',
  '        delay 0.5',
  '        repeat with mi in (menu items of menu 1 of pop)',
  '          try',
  '            set out to out & linefeed & (title of mi as text)',
  '          on error',
  '            set out to out & linefeed',
  '          end try',
  '        end repeat',
  '        key code 53',
  '        return out',
  '      end if',
  '      set idx to arg as integer',
  '      if idx > 0 then',
  '        click pop',
  '        delay 0.5',
  '        click menu item idx of menu 1 of pop',
  '        delay 1',
  '        set els to entire contents of group 1 of window 1',
  '      end if',
  '      repeat with e in els',
  '        try',
  '          if role of e is "AXButton" and name of e is "Connect" then',
  '            click e',
  '            return "ok"',
  '          end if',
  '        end try',
  '      end repeat',
  '      error "FortiClient Connect button not found"',
  '    end tell',
  '  end tell',
  'end run',
].join('\n');

/**
 * FortiClient on macOS has ONE system VPN service (Network Extension `com.fortinet.forticlient.macos.vpn`, listed as "VPN") for
 * all its profiles; `scutil --nc start` only wakes the extension and never receives the server or user, so the tunnel does not
 * come up. The FortiClient app pushes the chosen profile's config to the extension, so `up` drives the app (selector + Connect
 * button through System Events, see FORTI_UI_SCRIPT; FortiClient exposes no URL scheme, CLI or AppleScript dictionary for
 * this) and then polls the service state. Profiles are the FortiClient profile names. No credential is handled here.
 */
// FortiClient's accessibility titles and vpn.plist can differ in Unicode form (NFC vs NFD) or stray whitespace.
const normName = (s) => String(s ?? '').normalize('NFC').trim();
const foldName = (s) => normName(s).toLowerCase();
const foldNameTr = (s) => normName(s).toLocaleLowerCase('tr');
const sameName = (a, b) => normName(a) === normName(b);
/** 0-based index of `name` among `titles`: exact after NFC+trim, then case-insensitive (plain and Turkish casing); -1 if none. */
function findTitleIndex(titles, name) {
  const n = normName(name);
  let i = titles.findIndex((t) => normName(t) === n);
  if (i < 0) i = titles.findIndex((t) => foldName(t) === foldName(name) || foldNameTr(t) === foldNameTr(name));
  return i;
}

function forticlientAdapter(execFile, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), settleMs = 1500, tries = 30, confPath = FORTI_CONF } = {}) {
  const nc = (...a) => run(execFile, '/usr/sbin/scutil', ['--nc', ...a]);
  const service = async () => parseScutilList((await nc('list')).stdout).find((x) => x.forti);
  const ui = (action, name) => (screenLock.isLocked() ? Promise.reject(screenLock.lockedError('Driving FortiClient')) : run(execFile, '/usr/bin/osascript', ['-e', FORTI_UI_SCRIPT, action, name], { timeout: UI_MS, encoding: 'utf8', env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } }).catch((e) => {
    if (/not allowed assistive|\(-?(1002|25211|1719)\)/.test(e.message)) throw new Error('Agent Office needs the Accessibility permission (System Settings > Privacy & Security > Accessibility) to drive FortiClient');
    throw e;
  }));
  const conf = async () => (await run(execFile, '/usr/bin/plutil', ['-extract', 'Profiles', 'json', '-o', '-', confPath])).stdout;
  const profiles = async () => parseFortiProfiles(await conf());
  let lastUp = null;   // fallback when the service text does not reveal the server
  // The profile whose tunnel is up: matched by server host in the service text, else the one this adapter started.
  const active = async (svc) => {
    let text = '';
    try { text = `${(await nc('show', svc.name)).stdout}\n${(await nc('status', svc.name)).stdout}`; } catch { /* use the fallback */ }
    return activeFortiProfile(parseFortiServers(await conf()), text) || lastUp;
  };
  return {
    id: 'forticlient',
    available: () => true,
    list: async () => ((await service()) ? profiles() : []),
    // One shared service: it is "connected" for a profile only when that profile is the active one.
    status: async (name) => {
      const svc = await service();
      if (!svc) return 'unknown';
      const st = parseScutilStatus((await nc('status', svc.name)).stdout);
      if (st !== 'connected' && st !== 'connecting') { lastUp = null; return st; }
      const act = await active(svc);
      return sameName(act, name) && act ? st : (act ? 'disconnected' : 'unknown');
    },
    up: async (name) => {
      const svc = await service();
      if (!svc) throw new Error('FortiClient VPN service not found');
      if (!(await profiles()).some((p) => sameName(p, name))) throw new Error(`FortiClient profile not found: ${name}`);
      if (svc.state === 'connected') {
        const act = await active(svc);
        if (sameName(act, name)) return;
        throw new Error(act ? `FortiClient is connected to another profile (${act}); disconnect it first` : 'FortiClient is connected, but its profile could not be determined; disconnect it first');
      }
      if (svc.state !== 'connecting') {
        const lines = String((await ui('titles', '0')).stdout).split('\n').map((l) => l.replace(/\r$/, ''));
        const [current, ...titles] = lines;
        const at = findTitleIndex(titles, name);
        if (at < 0) throw new Error(`FortiClient profile not found in the selector: ${name}; available: ${titles.map(normName).filter(Boolean).join(', ') || '(none)'}`);
        await ui('connect', sameName(current, titles[at]) ? '0' : String(at + 1));
        lastUp = name;
      }
      let last = 'unknown';
      let seenActive = false;
      for (let i = 0; i < tries; i++) {
        await sleep(settleMs);
        last = parseScutilStatus((await nc('status', svc.name)).stdout);
        if (last === 'connected') return;
        if (last === 'connecting') seenActive = true;
        else if (last === 'disconnected' && seenActive) { lastUp = null; throw new Error('FortiClient could not bring the tunnel up; check the profile in FortiClient (saved password, token prompt)'); }
      }
      throw new Error(`FortiClient is still ${last === 'connecting' ? 'connecting' : last} after ${Math.round(tries * settleMs / 1000)}s (waiting for a login prompt or token in FortiClient?); not connected`);
    },
    down: async (name) => {
      const svc = await service();
      if (!svc) throw new Error('FortiClient VPN service not found');
      if (svc.state === 'disconnected') return;
      const act = await active(svc);
      if (act && !sameName(act, name)) throw new Error(`FortiClient is connected to ${act}, not ${name}; nothing disconnected`);
      try { await ui('disconnect', name); } catch { await nc('stop', svc.name); }
      lastUp = null;
    },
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
  const entries = normalizeConsent(consent);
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
  scutilAdapter, forticlientAdapter, parseFortiProfiles, parseFortiServers, activeFortiProfile, pruneStaleConsent, pruneStaleMfa, FORTI_UI_SCRIPT, rasdialAdapter, wgAdapter, tailscaleAdapter, adaptersFor, createVpn,
  normalizeConsent, consentIds, idOf, decide, grant, revoke, runCommand, ACTIONS,
};
