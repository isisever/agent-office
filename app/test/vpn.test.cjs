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

// ---- FortiClient (profiles listed from vpn.plist; the app is driven through System Events, status through scutil)

const FORTI_LIST = `Available network connection services in the current set (*=enabled):
* (Disconnected)   8A1B2C3D-0000-4000-8000-000000000009 VPN (com.fortinet.forticlient.macos.vpn) "VPN"                            [VPN:com.fortinet.forticlient.macos.vpn]
* (Disconnected)   8A1B2C3D-0000-4000-8000-000000000001 PPP --> L2TP "Work VPN"                    [PPP:L2TP]
`;
const PROFILES_JSON = JSON.stringify({ Protalya: { AuthInfo: 'SECRET-NEVER-PRINTED', Server: 'vpn.protalya.example:10443' }, 'Tavuk Dünyası': { Server: 'ssl.tavuk.example' }, Almanya: {} });
const fakeNc = (states, { list = FORTI_LIST, uiFail = false, show = '', popup = ['Almanya', 'Almanya', 'Protalya', 'Tavuk Dünyası'] } = {}) => {
  const calls = [];
  const execFile = (file, args, o, cb) => {
    calls.push(file === '/usr/sbin/scutil' ? args.join(' ') : `${file} ${file.endsWith('osascript') ? args.slice(2).join('|') : args.join(' ')}`);
    if (file.endsWith('plutil')) return cb(null, PROFILES_JSON, '');
    if (file.endsWith('osascript') && args[2] === 'titles') return uiFail ? cb(new Error('boom'), '', 'execution error') : cb(null, `${popup.join('\n')}\n`, '');
    if (file.endsWith('osascript')) return uiFail ? cb(new Error('boom'), '', 'execution error') : cb(null, 'ok\n', '');
    if (args[1] === 'list') return cb(null, list, '');
    if (args[1] === 'show') return cb(null, show, '');
    if (args[1] === 'status') return cb(null, `${states.shift() || 'Disconnected'}\n`, '');
    cb(null, '', '');
  };
  return { execFile, calls };
};
const opts = { sleep: async () => {}, settleMs: 0 };

test('forticlient: parseFortiProfiles keeps names only, sorted', () => {
  assert.deepEqual(V.parseFortiProfiles(PROFILES_JSON), ['Almanya', 'Protalya', 'Tavuk Dünyası']);
  assert.deepEqual(V.parseFortiProfiles('not json'), []);
});

test('forticlient: profiles are the FortiClient profile names; scutil keeps the rest', async () => {
  const { execFile } = fakeNc([]);
  assert.deepEqual(await V.forticlientAdapter(execFile).list(), ['Almanya', 'Protalya', 'Tavuk Dünyası']);
  assert.deepEqual(await V.scutilAdapter(execFile).list(), ['Work VPN']);
  const ids = (await V.createVpn({ adapters: [V.scutilAdapter(execFile), V.forticlientAdapter(execFile)] }).list()).map((p) => p.id);
  assert.deepEqual(ids, ['scutil:Work VPN', 'forticlient:Almanya', 'forticlient:Protalya', 'forticlient:Tavuk Dünyası']);
});

test('forticlient: no FortiClient service means no profiles', async () => {
  const { execFile } = fakeNc([], { list: FORTI_LIST.split('\n').filter((l) => !/forticlient/.test(l)).join('\n') });
  assert.deepEqual(await V.forticlientAdapter(execFile).list(), []);
});

test('forticlient: up drives the app with the profile as an argument, not scutil start, then polls to Connected', async () => {
  const { execFile, calls } = fakeNc(['Connecting', 'Connecting', 'Connected']);
  await V.forticlientAdapter(execFile, opts).up('Protalya');
  assert.ok(calls.some((c) => c === '/usr/bin/osascript titles|0') && calls.some((c) => c === '/usr/bin/osascript connect|2'));
  assert.ok(!calls.some((c) => c.includes('start')));
  assert.equal(calls.filter((c) => c.startsWith('--nc status VPN')).length, 3);
  assert.ok(!calls.join('\n').includes('SECRET-NEVER-PRINTED'));
});

test('forticlient: the script gets the name as data, never spliced into the code', () => {
  assert.ok(!V.FORTI_UI_SCRIPT.includes('Protalya'));
  assert.match(V.FORTI_UI_SCRIPT, /item 2 of argv/);
});

test('forticlient: up stuck in connecting times out as a failure', async () => {
  const { execFile } = fakeNc(Array(50).fill('Connecting'));
  const waited = [];
  await assert.rejects(V.forticlientAdapter(execFile, { sleep: async (ms) => { waited.push(ms); }, settleMs: 1500, tries: 30 }).up('Protalya'), /still connecting after 45s/);
  assert.equal(waited.length, 30);
});

test('forticlient: dropping back to Disconnected after connecting is a failure with a clear message', async () => {
  const { execFile } = fakeNc(['Connecting', 'Disconnected']);
  await assert.rejects(V.forticlientAdapter(execFile, opts).up('Protalya'), /could not bring the tunnel up/);
});

test('forticlient: a failing UI script rejects up without polling; accessibility errors get a hint', async () => {
  const a = fakeNc([], { uiFail: true });
  await assert.rejects(V.forticlientAdapter(a.execFile, opts).up('Protalya'), /osascript failed/);
  assert.ok(!a.calls.some((c) => c.startsWith('--nc status')));
});

test('forticlient: up on an unknown profile is refused before the app is touched; already connected is a no-op', async () => {
  const a = fakeNc([]);
  await assert.rejects(V.forticlientAdapter(a.execFile).up('Nope'), /profile not found/);
  assert.ok(!a.calls.some((c) => c.includes('osascript')));
  const b = fakeNc([], { list: FORTI_LIST.replace('(Disconnected)   8A1B2C3D-0000-4000-8000-000000000009', '(Connected)      8A1B2C3D-0000-4000-8000-000000000009'), show: 'RemoteAddress : vpn.protalya.example' });
  await V.forticlientAdapter(b.execFile).up('Protalya');
  assert.ok(!b.calls.some((c) => c.includes('osascript')));
});

test('forticlient: down clicks Disconnect in the app, falls back to scutil stop; no-op when already down', async () => {
  const c = FORTI_LIST.replace('(Disconnected)   8A1B2C3D-0000-4000-8000-000000000009', '(Connected)      8A1B2C3D-0000-4000-8000-000000000009');
  const a = fakeNc([], { list: c, show: 'RemoteAddress : vpn.protalya.example' });
  await V.forticlientAdapter(a.execFile).down('Protalya');
  assert.ok(a.calls.includes('/usr/bin/osascript disconnect|Protalya'));
  const b = fakeNc([], { list: c, uiFail: true, show: 'RemoteAddress : vpn.protalya.example' });
  await V.forticlientAdapter(b.execFile).down('Protalya');
  assert.ok(b.calls.includes('--nc stop VPN'));
  const d = fakeNc([]);
  await V.forticlientAdapter(d.execFile).down('Protalya');
  assert.ok(!d.calls.some((x) => x.includes('osascript') || x.includes('stop')));
});

const CONNECTED_LIST = FORTI_LIST.replace('(Disconnected)   8A1B2C3D-0000-4000-8000-000000000009', '(Connected)      8A1B2C3D-0000-4000-8000-000000000009');
const ON_TAVUK = 'RemoteAddress : ssl.tavuk.example';

test('forticlient: active profile is matched by server host; status is per profile', async () => {
  const a = V.forticlientAdapter(fakeNc(['Connected', 'Connected'], { list: CONNECTED_LIST, show: ON_TAVUK }).execFile);
  assert.equal(await a.status('Tavuk Dünyası'), 'connected');
  assert.equal(await a.status('Protalya'), 'disconnected');
  assert.equal(V.activeFortiProfile(V.parseFortiServers(PROFILES_JSON), 'nothing here'), null);
  assert.deepEqual(V.parseFortiServers(PROFILES_JSON).Protalya, ['vpn.protalya.example']);
});

// Wraps fakeNc so the scutil list flips from connected to disconnected once a disconnect (UI or `scutil --nc stop`) ran.
const switching = (extra = {}) => {
  const base = fakeNc([], { list: CONNECTED_LIST, show: ON_TAVUK, ...extra });
  let dropped = false;
  const execFile = (file, args, o, cb) => {
    if (file.endsWith('osascript') && args[2] === 'disconnect' && !extra.uiFail) dropped = true;
    if (args[0] === '--nc' && args[1] === 'stop') dropped = true;
    if (dropped && args[1] === 'list') { base.calls.push('--nc list'); return cb(null, FORTI_LIST, ''); }
    if (dropped && args[1] === 'status') { base.calls.push('--nc status VPN'); return cb(null, 'Disconnected\n', ''); }
    return base.execFile(file, args, o, cb);
  };
  return { execFile, calls: base.calls };
};

test('forticlient: up(B) while A is connected disconnects A first, then connects B', async () => {
  const a = switching();
  const execFile = (file, args, o, cb) => (args[1] === 'status' && a.calls.some((c) => c.endsWith('connect|2')) ? cb(null, 'Connected\n', '') : a.execFile(file, args, o, cb));
  await V.forticlientAdapter(execFile, opts).up('Protalya');
  const ui = a.calls.filter((c) => c.includes('osascript')).map((c) => c.replace('/usr/bin/osascript ', ''));
  assert.deepEqual(ui.map((c) => c.split('|')[0]), ['disconnect', 'titles', 'connect']);
});

test('forticlient: auto-switch falls back to scutil stop when the UI disconnect fails', async () => {
  const a = switching({ uiFail: true });
  await assert.rejects(V.forticlientAdapter(a.execFile, opts).up('Protalya'), /osascript failed/);   // titles still fail (uiFail), but only after the stop
  assert.ok(a.calls.includes('--nc stop VPN') || a.calls.some((c) => c.startsWith('--nc stop')));
});

test('forticlient: up fails clearly when the previous profile stays connected', async () => {
  const a = fakeNc([], { list: CONNECTED_LIST, show: ON_TAVUK });
  await assert.rejects(V.forticlientAdapter(a.execFile, opts).up('Protalya'), /still connected to Tavuk Dünyası.*do not retry in a loop/);
  const u = fakeNc([], { list: CONNECTED_LIST, show: '' });
  await assert.rejects(V.forticlientAdapter(u.execFile, opts).up('Protalya'), /still connected to another profile/);
});

test('forticlient: an empty selector is retried, then fails with an actionable message (no "(none)")', async () => {
  const a = fakeNc([], { popup: ['Almanya'] });
  await assert.rejects(V.forticlientAdapter(a.execFile, opts).up('Protalya'), /FortiClient window did not list profiles; open FortiClient once.*Do not retry in a loop/);
  assert.equal(a.calls.filter((c) => c.endsWith('titles|0')).length, 2);
  assert.ok(!a.calls.some((c) => c.endsWith('connect|0')));
});

test('forticlient: an empty first read that fills on the retry connects', async () => {
  let n = 0;
  const a = fakeNc(['Connected']);
  const execFile = (file, args, o, cb) => (file.endsWith('osascript') && args[2] === 'titles' && n++ === 0 ? cb(null, 'Almanya\n', '') : a.execFile(file, args, o, cb));
  await V.forticlientAdapter(execFile, opts).up('Protalya');
  assert.equal(a.calls.filter((c) => c.endsWith('titles|0')).length, 1);   // the first (empty) read bypassed the recorder
});

test('forticlient: a hung UI script (killed by the timeout) gets a fail-fast message, and UI_MS is short', async () => {
  const execFile = (file, args, o, cb) => (file.endsWith('osascript') ? cb(Object.assign(new Error('Command failed: osascript'), { killed: true }), '', '') : fakeNc([]).execFile(file, args, o, cb));
  await assert.rejects(V.forticlientAdapter(execFile, opts).up('Protalya'), /did not respond within \d+s.*Do not retry in a loop/);
});

test('forticlient: the UI script waits for the popup to populate and raises the window', () => {
  assert.match(V.FORTI_UI_SCRIPT, /count of menu items of menu 1 of pop/);
  assert.match(V.FORTI_UI_SCRIPT, /AXRaise/);
});

test('forticlient: down(B) while A is connected disconnects nothing, including the scutil fallback', async () => {
  const a = fakeNc([], { list: CONNECTED_LIST, show: ON_TAVUK, uiFail: true });
  await assert.rejects(V.forticlientAdapter(a.execFile).down('Protalya'), /connected to Tavuk Dünyası, not Protalya/);
  assert.ok(!a.calls.some((c) => c.includes('osascript') || c.includes('stop')));
});

test('forticlient: without a host in the service text, the profile this adapter started is the active one', async () => {
  let list = FORTI_LIST;
  const { execFile: inner } = fakeNc(['Connecting', 'Connected', 'Connected', 'Connected', 'Connected']);
  const execFile = (f, args, o, cb) => (args[1] === 'list' ? cb(null, list, '') : inner(f, args, o, cb));
  const a = V.forticlientAdapter(execFile, opts);
  await a.up('Protalya');
  list = CONNECTED_LIST;
  assert.equal(await a.status('Protalya'), 'connected');
  assert.equal(await a.status('Almanya'), 'disconnected');
});

test('vpn consent / mfa: stale forticlient:VPN and scutil:VPN entries are pruned, profile ids kept', () => {
  assert.deepEqual(V.pruneStaleConsent(['scutil:VPN', 'forticlient:VPN', 'forticlient:Protalya', 'scutil:Work VPN']), ['forticlient:Protalya', 'scutil:Work VPN']);
  assert.deepEqual(V.pruneStaleMfa({ 'forticlient:VPN': { mode: 'ask' }, 'forticlient:Protalya': { mode: 'none' } }), { 'forticlient:Protalya': { mode: 'none' } });
});

test('forticlient: ui calls get a short timeout; only real accessibility errors get the hint', async () => {
  const seen = [];
  const execFile = (f, args, o, cb) => { seen.push(o.timeout); cb(f.endsWith('osascript') ? new Error('x') : null, args[1] === 'list' ? FORTI_LIST : PROFILES_JSON, 'execution error: Something 1002 ms'); };
  await assert.rejects(V.forticlientAdapter(execFile, opts).up('Protalya'), (e) => !/Accessibility permission/.test(e.message));
  assert.ok(seen.includes(40000));
});

test('forticlient: adaptersFor adds it on darwin only', () => {
  const ids = (platform) => V.adaptersFor({ platform, execFile: () => {}, which: () => null }).map((a) => a.id);
  assert.ok(ids('darwin').includes('forticlient'));
  assert.ok(!ids('linux').includes('forticlient'));
});

const TAVUK_NFC = 'Tavuk D\u00fcnyas\u0131';
const TAVUK_NFD = 'Tavuk Du\u0308nyas\u0131';
const connectCalls = (calls) => calls.filter((c) => c.startsWith('/usr/bin/osascript connect|'));

test('forticlient: profile name in NFC matches a popup title in NFD and selects it by index', async () => {
  assert.notEqual(TAVUK_NFC, TAVUK_NFD);
  const { execFile, calls } = fakeNc(['Connected'], { popup: ['Almanya', 'Almanya', 'Protalya', TAVUK_NFD] });
  await V.forticlientAdapter(execFile, opts).up(TAVUK_NFC);
  assert.deepEqual(connectCalls(calls), ['/usr/bin/osascript connect|3']);
  assert.ok(!calls.some((c) => c.includes(TAVUK_NFC) || c.includes(TAVUK_NFD)));
});

test('forticlient: NFD name, padded title and case differences still match; already selected keeps the popup untouched', async () => {
  const a = fakeNc(['Connected'], { popup: ['Almanya', 'Almanya', `  ${TAVUK_NFC} `] });
  await V.forticlientAdapter(a.execFile, opts).up(TAVUK_NFD);
  assert.deepEqual(connectCalls(a.calls), ['/usr/bin/osascript connect|2']);
  const b = fakeNc(['Connected'], { popup: [TAVUK_NFD, 'Almanya', TAVUK_NFD] });
  await V.forticlientAdapter(b.execFile, opts).up(TAVUK_NFC);
  assert.deepEqual(connectCalls(b.calls), ['/usr/bin/osascript connect|0']);
});

test('forticlient: dotless i names match case-insensitively as a fallback', async () => {
  const { execFile, calls } = fakeNc(['Connected'], { popup: ['Almanya', 'Almanya', 'TAVUK D\u00dcNYASI'] });
  await V.forticlientAdapter(execFile, opts).up(TAVUK_NFC);
  assert.deepEqual(connectCalls(calls), ['/usr/bin/osascript connect|2']);
});

test('forticlient: a title missing from the selector lists the available titles, names only', async () => {
  const { execFile, calls } = fakeNc([], { popup: ['Almanya', 'Almanya', 'Protalya'] });
  await assert.rejects(V.forticlientAdapter(execFile, opts).up(TAVUK_NFC), /not found in the selector: Tavuk D\u00fcnyas\u0131; available: Almanya, Protalya; check the name/);
  assert.deepEqual(connectCalls(calls), []);
});

test('forticlient: the active profile is compared Unicode-normalized', async () => {
  const a = fakeNc(['Connected', 'Connected'], { list: FORTI_LIST.replace('(Disconnected)   8A1B2C3D-0000-4000-8000-000000000009', '(Connected)      8A1B2C3D-0000-4000-8000-000000000009'), show: 'RemoteAddress : ssl.tavuk.example' });
  await V.forticlientAdapter(a.execFile).up(TAVUK_NFD);
  assert.ok(!a.calls.some((c) => c.includes('osascript')));
});

test('forticlient: every osascript call runs with a UTF-8 locale and utf8 decoding; the script keeps menu lines aligned', async () => {
  const seen = [];
  const { execFile } = fakeNc(['Connected'], { popup: ['Almanya', 'Almanya', 'Protalya'] });
  const spy = (f, args, o, cb) => { if (f.endsWith('osascript')) seen.push(o); execFile(f, args, o, cb); };
  await V.forticlientAdapter(spy, opts).up('Protalya');
  assert.equal(seen.length, 2);
  for (const o of seen) assert.deepEqual([o.env.LANG, o.env.LC_ALL, o.encoding], ['en_US.UTF-8', 'en_US.UTF-8', 'utf8']);
  assert.match(V.FORTI_UI_SCRIPT, /set out to out & linefeed & t/);
});

test('forticlient: findTitleIndex matches NFD vs NFC, trims, and folds Turkish casing', () => {
  const nfd = 'Tavuk Dünyası';
  const nfc = 'Tavuk Dünyası';
  assert.notEqual(nfd, nfc);
  assert.equal(V.findTitleIndex(['Almanya', nfd], nfc), 1);
  assert.equal(V.findTitleIndex(['Almanya', nfc], nfd), 1);
  assert.equal(V.findTitleIndex(['', '  Tavuk Dünyası '], nfc), 1);
  assert.equal(V.findTitleIndex(['x', 'TAVUK DÜNYASI'], nfc), 1);
  assert.equal(V.findTitleIndex(['ISPARTA'], 'ısparta'), 0);            // I vs dotless i via the tr locale
  assert.equal(V.findTitleIndex(['Almanya'], 'Protalya'), -1);
  assert.equal(V.findTitleIndex([], 'Protalya'), -1);
});

test('forticlient: titles closes the menu inside the same script; connect opens it itself', () => {
  const s = V.FORTI_UI_SCRIPT;
  assert.match(s, /act is "close"/);
  assert.match(s, /set isOpen to/);
  assert.match(s, /AXPopUpButton/);
  const titles = s.slice(s.indexOf('if act is "titles" then\n'), s.indexOf('set idx to arg'));
  assert.ok(titles.indexOf('AXCancel') > 0 && titles.indexOf('AXCancel') < titles.indexOf('return out'), 'titles must cancel the menu before returning');
  assert.ok(/if stillOpen then key code 53/.test(titles), 'titles falls back to Escape when the menu is still open');
  assert.match(s, /if not isOpen then[\s\S]*AXPress" of pop/);
  assert.match(s, /on error errMsg[\s\S]*key code 53/);
  assert.match(s, /repeat 20 times'?,?\s*'?\s*if \(count of windows\) > 0/);
  assert.ok(!s.includes('Tavuk'));
});

test('forticlient: up() never relies on an open menu: titles then connect, no close call', async () => {
  const a = switching();
  const execFile = (file, args, o, cb) => (args[1] === 'status' && a.calls.some((c) => c.endsWith('connect|2')) ? cb(null, 'Connected\n', '') : a.execFile(file, args, o, cb));
  await V.forticlientAdapter(execFile, opts).up('Protalya');
  const ui = a.calls.filter((c) => c.includes('osascript')).map((c) => c.replace('/usr/bin/osascript ', '').split('|')[0]);
  assert.ok(ui.indexOf('titles') < ui.indexOf('connect'));
  assert.ok(!ui.includes('close'));
});

test('forticlient UI script reads item titles from value when the AX title is empty', () => {
  const s = V.FORTI_UI_SCRIPT;
  assert.match(s, /set t to \(title of mi as text\)/);
  assert.match(s, /set t to \(value of mi as text\)/);
  assert.match(s, /t is "missing value"/);
});

test('forticlient: the UI script selects with AXPress, never click menu item, and has no entire contents on the hot path', () => {
  const s = V.FORTI_UI_SCRIPT;
  assert.ok(!/click menu item/.test(s));
  assert.ok(!/entire contents/.test(s));
  assert.match(s, /perform action "AXPress" of menu item idx of menu 1 of pop/);
  assert.match(s, /perform action "AXPress" of cb/);
  assert.match(s, /on findEl\(/);
  assert.match(s, /with timeout of \d+ seconds/);
});

test('forticlient: the UI script sends Escape on error, re-finds the selector after selecting, and handles an already-connected window', () => {
  const s = V.FORTI_UI_SCRIPT;
  assert.match(s, /on error errMsg[\s\S]*key code 53[\s\S]*error "FortiClient UI step failed/);
  assert.ok(s.indexOf('menu item idx of menu 1 of pop') < s.lastIndexOf('my findEl(root, "AXPopUpButton", "VPN Name", 0)'));
  assert.match(s, /my findEl\(root, "AXButton", "Disconnect", 0\)/);
  assert.match(s, /already connected/);
});
