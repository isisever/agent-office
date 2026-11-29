// VPN adapters, consent and the ao-vpn command: node --test app/test/vpn.test.cjs
// execFile is mocked everywhere: no real VPN is listed, connected or disconnected.
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../src/vpn.js');
const CLI = require('../src/vpn-cli.js');

const SCUTIL_LIST = `Available network connection services in the current set (*=enabled):
* (Disconnected)   8A1B2C3D-0000-4000-8000-000000000001 PPP --> L2TP         "Work VPN"                    [PPP:L2TP]
* (Connected)      8A1B2C3D-0000-4000-8000-000000000002 VPN (com.fortinet.forticlient.macos.vpn) "Forti Office"      [VPN:com.fortinet.forticlient.macos.vpn]
  (Disconnected)   8A1B2C3D-0000-4000-8000-000000000003 IPSec --> Ethernet   "Old IKEv2"                   [IPSec]
`;

/** An execFile double: routes by "file args" through `table`, records every call. */
function fakeExec(table) {
  const calls = [];
  const fn = (file, args, _opts, cb) => {
    calls.push([file, ...args]);
    const key = [file, ...args].join(' ');
    const hit = Object.entries(table).find(([k]) => key === k || key.endsWith(k));
    if (!hit) return cb(new Error(`unexpected: ${key}`), '', '');
    const v = hit[1];
    if (v instanceof Error) return cb(v, '', v.message);
    cb(null, v, '');
  };
  fn.calls = calls;
  return fn;
}

test('scutil list parsing: names, uuids and states', () => {
  const items = V.parseScutilList(SCUTIL_LIST);
  assert.deepEqual(items.map((x) => x.name), ['Work VPN', 'Forti Office', 'Old IKEv2']);
  assert.deepEqual(items.map((x) => x.state), ['disconnected', 'connected', 'disconnected']);
  assert.equal(items[0].uuid, '8A1B2C3D-0000-4000-8000-000000000001');
  assert.deepEqual(V.parseScutilList('garbage\n'), []);
});

test('scutil status parsing reads the first line', () => {
  assert.equal(V.parseScutilStatus('Connected\nExtended Status...'), 'connected');
  assert.equal(V.parseScutilStatus('Disconnected\n'), 'disconnected');
  assert.equal(V.parseScutilStatus('Connecting\n'), 'connecting');
  assert.equal(V.parseScutilStatus('???'), 'unknown');
});

test('rasdial: phonebook list and status parsing', () => {
  assert.deepEqual(V.parseRasList('Office VPN\r\n\r\nHome\r\n'), ['Office VPN', 'Home']);
  assert.equal(V.parseRasdialStatus('Connected to\r\nOffice VPN\r\nCommand completed successfully.\r\n', 'office vpn'), 'connected');
  assert.equal(V.parseRasdialStatus('Connected to\r\nOffice VPN\r\nCommand completed successfully.\r\n', 'Home'), 'disconnected');
  assert.equal(V.parseRasdialStatus('No connections\r\nCommand completed successfully.\r\n', 'Home'), 'disconnected');
});

test('tailscale status parsing', () => {
  assert.equal(V.parseTailscaleStatus('{"BackendState":"Running"}'), 'connected');
  assert.equal(V.parseTailscaleStatus('{"BackendState":"Stopped"}'), 'disconnected');
  assert.equal(V.parseTailscaleStatus('nope'), 'unknown');
});

test('scutil adapter runs execFile with argument arrays and the profile name as one argument', async () => {
  const exec = fakeExec({ '/usr/sbin/scutil --nc list': SCUTIL_LIST, '/usr/sbin/scutil --nc start Work VPN': '', '/usr/sbin/scutil --nc status Work VPN': 'Disconnected\n' });
  const vpn = V.createVpn({ adapters: [V.scutilAdapter(exec)] });
  const p = await vpn.resolve('work vpn');
  assert.equal(p.id, 'scutil:Work VPN');
  await vpn.up(p);
  assert.deepEqual(exec.calls.at(-1), ['/usr/sbin/scutil', '--nc', 'start', 'Work VPN']);
  assert.equal(await vpn.status(p), 'disconnected');
});

test('a name that is not in the adapter list is refused before any command is built', async () => {
  const exec = fakeExec({ '/usr/sbin/scutil --nc list': SCUTIL_LIST });
  const vpn = V.createVpn({ adapters: [V.scutilAdapter(exec)] });
  await assert.rejects(vpn.resolve('x; rm -rf /'), /not a known VPN profile/);
  assert.equal(exec.calls.length, 1);
  assert.deepEqual(exec.calls[0].slice(1), ['--nc', 'list']);
});

test('rasdial adapter: up and down arguments', async () => {
  const exec = fakeExec({ 'Get-VpnConnection | ForEach-Object { $_.Name }': 'Office VPN\r\n', 'rasdial Office VPN': 'ok', 'rasdial Office VPN /disconnect': 'ok' });
  const vpn = V.createVpn({ adapters: [V.rasdialAdapter(exec)] });
  const p = await vpn.resolve('Office VPN');
  await vpn.up(p); await vpn.down(p);
  assert.deepEqual(exec.calls.slice(-2), [['rasdial', 'Office VPN'], ['rasdial', 'Office VPN', '/disconnect']]);
});

test('adapters: CLI adapters appear only when on PATH; ambiguous names need the full id', async () => {
  const none = V.adaptersFor({ execFile: fakeExec({}), platform: 'linux', which: () => null });
  assert.deepEqual(none, []);
  const exec = fakeExec({ '/bin/tailscale status --json': '{"BackendState":"Running"}' });
  const ads = V.adaptersFor({ execFile: exec, platform: 'linux', which: (b) => (b === 'tailscale' ? '/bin/tailscale' : null) });
  assert.deepEqual(ads.map((a) => a.id), ['tailscale']);
  const dup = V.createVpn({ adapters: [
    { id: 'a', list: async () => ['Corp'], status: async () => 'unknown' },
    { id: 'b', list: async () => ['Corp'], status: async () => 'unknown' }] });
  await assert.rejects(dup.resolve('Corp'), /more than one/);
  assert.equal((await dup.resolve('b:Corp')).adapter, 'b');
});

test('consent decision: only up needs it, once per profile; grant and revoke are pure', () => {
  assert.equal(V.decide({ consent: [], profileId: 'scutil:Work', action: 'up' }), 'ask');
  assert.equal(V.decide({ consent: ['scutil:Work'], profileId: 'scutil:Work', action: 'up' }), 'allow');
  assert.equal(V.decide({ consent: ['scutil:Work'], profileId: 'scutil:Other', action: 'up' }), 'ask');
  for (const a of ['status', 'list']) assert.equal(V.decide({ consent: [], profileId: 'x', action: a }), 'allow');
  assert.equal(V.decide({ consent: [], profileId: 'x', action: 'down' }), 'ask');   // down needs consent too
  assert.equal(V.decide({ consent: ['x#aaa'], profileId: 'x', action: 'up', hash: 'bbb' }), 'ask');   // config hash changed: consent void
  assert.equal(V.decide({ consent: ['x#aaa'], profileId: 'x', action: 'up', hash: 'aaa' }), 'allow');
  const c = ['b', 'a'];
  assert.deepEqual(V.grant(c, 'c'), ['a', 'b', 'c']);
  assert.deepEqual(c, ['b', 'a']);
  assert.deepEqual(V.revoke(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(V.normalizeConsent(['a', 'a', 5, '', null, ' b ']), ['a', 'b']);
  assert.deepEqual(V.normalizeConsent('nope'), []);
});

function harness({ consent = [], answer = true } = {}) {
  const calls = { up: 0, down: 0, asked: [] };
  const state = { consent };
  const profile = { id: 'scutil:Work', adapter: 'scutil', name: 'Work' };
  const deps = {
    vpn: { list: async () => [profile], resolve: async (r) => { if (r !== 'Work') throw new Error(`"${r}" is not a known VPN profile`); return profile; },
      status: async () => 'disconnected', up: async () => { calls.up++; }, down: async () => { calls.down++; } },
    getConsent: () => state.consent, setConsent: (l) => { state.consent = l; },
    ask: async (p) => { calls.asked.push(p.name); return answer; },
  };
  return { deps, calls, state };
}

test('ao-vpn up: first use asks once, stores consent and connects; later uses are silent', async () => {
  const h = harness();
  assert.equal((await V.runCommand({ action: 'up', profile: 'Work' }, h.deps)).ok, true);
  assert.deepEqual(h.calls.asked, ['Work']);
  assert.deepEqual(h.state.consent, ['scutil:Work']);
  assert.equal(h.calls.up, 1);
  await V.runCommand({ action: 'up', profile: 'Work' }, h.deps);
  assert.deepEqual(h.calls.asked, ['Work']);
  assert.equal(h.calls.up, 2);
});

test('ao-vpn up: a refusal connects nothing and stores nothing; revoke asks again', async () => {
  const h = harness({ answer: false });
  const r = await V.runCommand({ action: 'up', profile: 'Work' }, h.deps);
  assert.equal(r.ok, false);
  assert.equal(h.calls.up, 0);
  assert.deepEqual(h.state.consent, []);
  const g = harness({ consent: ['scutil:Work'] });
  g.deps.setConsent(V.revoke(g.state.consent, 'scutil:Work'));
  await V.runCommand({ action: 'up', profile: 'Work' }, g.deps);
  assert.deepEqual(g.calls.asked, ['Work']);
});

test('ao-vpn list and status never ask, down needs consent; unknown profile and bad action are errors', async () => {
  const h = harness();
  assert.match((await V.runCommand({ action: 'list' }, h.deps)).text, /scutil:Work/);
  assert.match((await V.runCommand({ action: 'status' }, h.deps)).text, /scutil:Work: disconnected/);
  assert.match((await V.runCommand({ action: 'status', profile: 'Work' }, h.deps)).text, /disconnected/);
  assert.equal(h.calls.asked.length, 0);
  assert.equal((await V.runCommand({ action: 'down', profile: 'Work' }, h.deps)).ok, true);
  assert.equal(h.calls.asked.length, 1);
  assert.equal((await V.runCommand({ action: 'up', profile: 'Nope' }, h.deps)).ok, false);
  assert.equal((await V.runCommand({ action: 'format' }, h.deps)).ok, false);
});

test('ao-vpn CLI: argument parsing and the exit codes', async () => {
  assert.deepEqual(CLI.parseArgs(['up', 'Work VPN']), { action: 'up', profile: 'Work VPN' });
  assert.deepEqual(CLI.parseArgs(['status']), { action: 'status', profile: '' });
  assert.throws(() => CLI.parseArgs(['up']), /usage/);
  assert.throws(() => CLI.parseArgs(['up', 'a', 'b']), /unexpected argument/);
  assert.throws(() => CLI.parseArgs(['list', 'x']), /usage/);
  assert.throws(() => CLI.parseArgs(['up', '--force']), /unknown option/);
  assert.throws(() => CLI.parseArgs([]), /usage/);
  const out = []; const err = [];
  const io = { out: (s) => out.push(s), err: (s) => err.push(s) };
  assert.equal(await CLI.main(['status'], {}, io), 1);
  assert.match(err[0], /off for this session/);
  const env = { [CLI.SOCKET_ENV]: '/s', [CLI.TOKEN_ENV]: 't' };
  assert.equal(await CLI.main(['list'], env, io, { call: async () => ({ ok: true, text: 'scutil:Work' }) }), 0);
  assert.equal(out[0], 'scutil:Work');
  assert.equal(await CLI.main(['up', 'Work'], env, io, { call: async (_s, _t, p) => ({ ok: false, error: `no ${p.profile}` }) }), 1);
  assert.match(err.at(-1), /no Work/);
  assert.equal(await CLI.main(['bogus'], env, io), 2);
});

// ---- FortiClient (Network Extension service driven through scutil)

const FORTI_LIST = `Available network connection services in the current set (*=enabled):
* (Disconnected)   8A1B2C3D-0000-4000-8000-000000000009 VPN (com.fortinet.forticlient.macos.vpn) "VPN"                            [VPN:com.fortinet.forticlient.macos.vpn]
* (Disconnected)   8A1B2C3D-0000-4000-8000-000000000001 PPP --> L2TP "Work VPN"                    [PPP:L2TP]
`;
const fakeNc = (states) => {
  const calls = [];
  const execFile = (file, args, o, cb) => {
    calls.push(args.join(' '));
    if (args[1] === 'list') return cb(null, FORTI_LIST, '');
    if (args[1] === 'status') return cb(null, `${states.shift() || 'Disconnected'}\n`, '');
    cb(null, '', '');
  };
  return { execFile, calls };
};

test('forticlient: listed under its own adapter, scutil keeps the rest', async () => {
  const { execFile } = fakeNc([]);
  assert.deepEqual(await V.forticlientAdapter(execFile).list(), ['VPN']);
  assert.deepEqual(await V.scutilAdapter(execFile).list(), ['Work VPN']);
  const ids = (await V.createVpn({ adapters: [V.scutilAdapter(execFile), V.forticlientAdapter(execFile)] }).list()).map((p) => p.id);
  assert.deepEqual(ids, ['scutil:Work VPN', 'forticlient:VPN']);
});

test('forticlient: up starts the tunnel and succeeds once it goes connecting, then Connected', async () => {
  const { execFile, calls } = fakeNc(['Connecting', 'Connecting', 'Connected']);
  await V.forticlientAdapter(execFile, { sleep: async () => {}, settleMs: 0 }).up('VPN');
  assert.ok(calls.includes('--nc start VPN'));
  assert.equal(calls.filter((c) => c.startsWith('--nc status')).length, 3);
});

test('forticlient: up stuck in connecting times out as a failure', async () => {
  const { execFile } = fakeNc(Array(50).fill('Connecting'));
  const waited = [];
  await assert.rejects(V.forticlientAdapter(execFile, { sleep: async (ms) => { waited.push(ms); }, settleMs: 1500, tries: 30 }).up('VPN'), /still connecting after 45s/);
  assert.equal(waited.length, 30);
});

test('forticlient: Disconnected after start is a failure with a clear message', async () => {
  const { execFile } = fakeNc(['Connecting', 'Disconnected']);
  await assert.rejects(V.forticlientAdapter(execFile, { sleep: async () => {}, settleMs: 0 }).up('VPN'), /did not start the tunnel/);
});

test('vpn consent: a 1.1.7 scutil:X entry counts for forticlient:X, not the other way round', () => {
  assert.equal(V.decide({ consent: ['scutil:VPN'], profileId: 'forticlient:VPN', action: 'up' }), 'allow');
  assert.equal(V.decide({ consent: ['scutil:Other'], profileId: 'forticlient:VPN', action: 'up' }), 'ask');
  assert.equal(V.decide({ consent: ['forticlient:VPN'], profileId: 'scutil:VPN', action: 'up' }), 'ask');
});

test('forticlient: up on an unknown service is refused before start; already connected is a no-op', async () => {
  const a = fakeNc([]);
  await assert.rejects(V.forticlientAdapter(a.execFile).up('Nope'), /not found/);
  assert.ok(!a.calls.some((c) => c.includes('start')));
  const b = { execFile: (f, args, o, cb) => cb(null, args[1] === 'list' ? FORTI_LIST.replace('(Disconnected)   8A1B2C3D-0000-4000-8000-000000000009', '(Connected)      8A1B2C3D-0000-4000-8000-000000000009') : '', '') };
  await V.forticlientAdapter(b.execFile).up('VPN');
});

test('forticlient: adaptersFor adds it on darwin only', () => {
  const ids = (platform) => V.adaptersFor({ platform, execFile: () => {}, which: () => null }).map((a) => a.id);
  assert.ok(ids('darwin').includes('forticlient'));
  assert.ok(!ids('linux').includes('forticlient'));
});
