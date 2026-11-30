'use strict';
// ao-vpn CLI: `ao-vpn status|list|up <profile>|down <profile>`. A thin client of the running app: the app owns the
// consent store, the one-time approval dialog and the VPN commands, so this script only parses the arguments and
// talks to the app's local socket (env AGENT_OFFICE_VPN_SOCKET + AGENT_OFFICE_VPN_TOKEN, set per session). No credential
// passes through here.
const net = require('node:net');
const V = require('./vpn.js');

const SOCKET_ENV = 'AGENT_OFFICE_VPN_SOCKET';
const TOKEN_ENV = 'AGENT_OFFICE_VPN_TOKEN';
const WAIT_MS = 5 * 60 * 1000;   // the person may take a while to answer the approval

/** argv (without node + script) → { action, profile }. Throws a clear Error on a malformed call. */
function parseArgs(argv) {
  const a = Array.isArray(argv) ? argv.filter((x) => typeof x === 'string') : [];
  const action = a[0];
  if (!V.ACTIONS.has(action)) throw new Error('usage: ao-vpn status|list|up <profile>|down <profile>');
  const rest = a.slice(1);
  if (rest.some((x) => x.startsWith('-'))) throw new Error(`unknown option: ${rest.find((x) => x.startsWith('-'))}`);
  if ((action === 'up' || action === 'down') && rest.length === 0) throw new Error(`usage: ao-vpn ${action} <profile>`);
  if (action === 'list' && rest.length) throw new Error('usage: ao-vpn list');
  if (rest.length > 1) throw new Error(`unexpected argument: ${rest[1]} (quote a profile name that has spaces)`);
  return { action, profile: rest[0] || '' };
}

/** One request to the app. Resolves { ok, text } | { ok:false, error }. */
function call(socketFile, token, payload, createConnection = net.createConnection, waitMs = WAIT_MS) {
  return new Promise((resolve) => {
    const conn = createConnection(socketFile);
    let buf = '';
    const done = (v) => { clearTimeout(timer); conn.destroy(); resolve(v); };
    const timer = setTimeout(() => done({ ok: false, error: 'timeout waiting for the app (no answer in 5 min); report this to the person, do not retry in a loop' }), waitMs);
    conn.on('error', () => done({ ok: false, error: 'Agent Office is not reachable' }));
    conn.on('data', (c) => {
      buf += c;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      try { const m = JSON.parse(buf.slice(0, i)); done(m.ok ? m.result : { ok: false, error: m.error || 'failed' }); } catch { done({ ok: false, error: 'bad reply' }); }
    });
    conn.on('connect', () => conn.write(`${JSON.stringify({ token, tool: 'vpn', args: payload })}\n`));
  });
}

/** Run the CLI. Returns the exit code; output goes through io.out / io.err. */
async function main(argv, env = process.env, io = { out: (s) => console.log(s), err: (s) => console.error(s) }, deps = {}) {
  let cmd;
  try { cmd = parseArgs(argv); } catch (e) { io.err(`ao-vpn: ${e.message}`); return 2; }
  if (!env[SOCKET_ENV] || !env[TOKEN_ENV]) { io.err('ao-vpn: VPN control is off for this session (not started by Agent Office)'); return 1; }
  const r = await (deps.call || call)(env[SOCKET_ENV], env[TOKEN_ENV], cmd);
  if (r.ok) { io.out(r.text); return 0; }
  io.err(`ao-vpn: ${r.error}`);
  return 1;
}

module.exports = { parseArgs, call, main, SOCKET_ENV, TOKEN_ENV };
if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
