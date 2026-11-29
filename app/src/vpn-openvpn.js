'use strict';
// OpenVPN GUI clients as VPN adapters (same interface as vpn.js: id, available(), list(), status(name), up(name), down(name)).
//  - Tunnelblick (macOS): driven through its AppleScript dictionary (configurations, state, connect, disconnect). Profile names
//    travel as osascript arguments (`on run argv`), never inside the script text. Tunnelblick keeps the credentials (its own
//    keychain entries or its own prompt window); nothing here reads, prints or stores one.
//  - OpenVPN GUI (Windows): `openvpn-gui.exe --command connect|disconnect <name>`; names come from the config folder.
// The plain `openvpn` binary (brew) lives in vpn-mfa.js (management interface, code on a private socket, never argv).
// OpenVPN Connect (macOS) has no CLI or AppleScript dictionary: it is not driven.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const EXEC_MS = 30000;
const TB_APP = '/Applications/Tunnelblick.app';
const NAME_MAX = 200;

function run(execFile, file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: EXEC_MS, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8', ...opts }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${path.basename(file)} failed: ${String(stderr || err.message || err).trim().split('\n')[0].slice(0, 160)}`));
      resolve(String(stdout || ''));
    });
  });
}
const cleanName = (s) => String(s || '').trim().slice(0, NAME_MAX);

const TB_LIST = 'tell application "Tunnelblick"\nset out to ""\nrepeat with c in configurations\nset out to out & (name of c) & linefeed\nend repeat\nreturn out\nend tell';
const TB_STATE = 'on run argv\ntell application "Tunnelblick" to return state of first configuration whose name is (item 1 of argv)\nend run';
const TB_CONNECT = 'on run argv\ntell application "Tunnelblick" to connect (item 1 of argv)\nend run';
const TB_DISCONNECT = 'on run argv\ntell application "Tunnelblick" to disconnect (item 1 of argv)\nend run';

/** Tunnelblick state words → the adapter vocabulary. EXITING = no tunnel; the in-between words are all "connecting". */
function parseTunnelblickState(out) {
  const s = String(out || '').trim().toUpperCase();
  if (!s) return 'unknown';
  if (s === 'CONNECTED') return 'connected';
  if (s === 'EXITING' || s === 'SLEEP') return 'disconnected';
  return 'connecting';
}

function tunnelblickAdapter(execFile, { exists = (f) => fs.existsSync(f) } = {}) {
  const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
  const osa = (script, name) => run(execFile, 'osascript', ['-e', script, ...(name === undefined ? [] : [name])], { env });
  const listNames = async () => (await osa(TB_LIST)).split(/\r?\n|\r/).map(cleanName).filter(Boolean);
  const known = async (name) => {
    const hit = (await listNames()).find((n) => n === cleanName(name));
    if (!hit) throw new Error('no such Tunnelblick configuration');
    return hit;
  };
  return {
    id: 'tunnelblick',
    available: () => exists(TB_APP),
    list: async () => (exists(TB_APP) ? listNames() : []),
    status: async (name) => parseTunnelblickState(await osa(TB_STATE, await known(name))),
    up: async (name) => { await osa(TB_CONNECT, await known(name)); },
    down: async (name) => { await osa(TB_DISCONNECT, await known(name)); },
  };
}

function openvpnGuiAdapter(execFile, { env = process.env, readdir = (d) => fs.readdirSync(d), exists = (f) => fs.existsSync(f) } = {}) {
  const exe = path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'OpenVPN', 'bin', 'openvpn-gui.exe');
  const dir = path.win32.join(env.USERPROFILE || '', 'OpenVPN', 'config');
  const names = () => { try { return readdir(dir).filter((f) => /\.ovpn$/i.test(f)).map((f) => f.replace(/\.ovpn$/i, '')); } catch { return []; } };
  const known = (name) => { const hit = names().find((n) => n === cleanName(name)); if (!hit) throw new Error('no such OpenVPN GUI config'); return hit; };
  return {
    id: 'openvpn-gui',
    available: () => exists(exe),
    list: async () => (exists(exe) ? names() : []),
    status: async () => 'unknown',   // the GUI has no query command
    up: async (name) => { await run(execFile, exe, ['--command', 'connect', known(name)]); },
    down: async (name) => { await run(execFile, exe, ['--command', 'disconnect', known(name)]); },
  };
}

/** Adapters for this platform; a client that is not installed lists nothing. */
function openvpnAdapters({ execFile = cp.execFile, platform = process.platform, exists, env, readdir } = /** @type {any} */ ({})) {
  if (platform === 'darwin') return [tunnelblickAdapter(execFile, { exists })];
  if (platform === 'win32') return [openvpnGuiAdapter(execFile, { env, readdir, exists })];
  return [];
}

module.exports = { openvpnAdapters, tunnelblickAdapter, openvpnGuiAdapter, parseTunnelblickState, TB_LIST, TB_STATE, TB_CONNECT, TB_DISCONNECT };
