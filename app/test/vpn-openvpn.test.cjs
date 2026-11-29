// OpenVPN GUI adapters: node --test app/test/vpn-openvpn.test.cjs. execFile is mocked: no client runs, nothing connects.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const O = require('../src/vpn-openvpn.js');
const V = require('../src/vpn.js');
const M = require('../src/vpn-mfa.js');

const mock = (states = {}) => {
  const calls = [];
  const fn = (file, args, _o, cb) => {
    calls.push({ file, args });
    const script = args[1];
    if (script === O.TB_LIST) return cb(null, 'Office\nCafé, Home\n', '');
    if (script === O.TB_STATE) return cb(null, `${states[args[2]] || 'EXITING'}\n`, '');
    return cb(null, '', '');
  };
  return { fn, calls };
};

test('tunnelblick: not installed lists nothing and runs nothing', async () => {
  const m = mock(); const a = O.tunnelblickAdapter(m.fn, { exists: () => false });
  assert.equal(a.available(), false);
  assert.deepEqual(await a.list(), []);
  assert.equal(m.calls.length, 0);
});

test('tunnelblick: list, state mapping, connect and disconnect pass the name as an argument only', async () => {
  const m = mock({ Office: 'CONNECTED', 'Café, Home': 'GET_CONFIG' });
  const a = O.tunnelblickAdapter(m.fn, { exists: () => true });
  assert.deepEqual(await a.list(), ['Office', 'Café, Home']);
  assert.equal(await a.status('Office'), 'connected');
  assert.equal(await a.status('Café, Home'), 'connecting');
  await a.up('Office'); await a.down('Office');
  const up = m.calls.find((c) => c.args[1] === O.TB_CONNECT);
  assert.deepEqual(up.args.slice(2), ['Office']);
  for (const c of m.calls) assert.ok(!c.args[1].includes('Office'), 'name never inside the script text');
  assert.equal(O.parseTunnelblickState('EXITING'), 'disconnected');
  assert.equal(O.parseTunnelblickState(''), 'unknown');
});

test('tunnelblick: a name that is not in its own list is refused before any command', async () => {
  const m = mock(); const a = O.tunnelblickAdapter(m.fn, { exists: () => true });
  await assert.rejects(a.up('evil" & do shell script "x'), /no such/);
  assert.ok(!m.calls.some((c) => c.args[1] === O.TB_CONNECT));
});

test('facade: tunnelblick profiles are listed as tunnelblick:<name>', async () => {
  const m = mock();
  const vpn = V.createVpn({ adapters: [O.tunnelblickAdapter(m.fn, { exists: () => true })] });
  assert.deepEqual((await vpn.list()).map((p) => p.id), ['tunnelblick:Office', 'tunnelblick:Café, Home']);
  assert.deepEqual(O.openvpnAdapters({ platform: 'linux' }), []);
});

test('openvpn-gui (windows): config names only, command args carry just the name', async () => {
  const calls = [];
  const a = O.openvpnGuiAdapter((f, args, _o, cb) => { calls.push(args); cb(null, '', ''); }, { env: { USERPROFILE: 'C:\\u' }, exists: () => true, readdir: () => ['work.ovpn', 'notes.txt'] });
  assert.deepEqual(await a.list(), ['work']);
  await a.up('work');
  assert.deepEqual(calls[0], ['--command', 'connect', 'work']);
  await assert.rejects(a.up('nope'), /no such/);
});

// ---- password + code appended (openvpn binary, vpn-mfa.js)

test('mfa: append flag is stored without any secret and survives normalize', () => {
  assert.deepEqual(M.withMode({}, 'p', 'ask', '', true), { p: { mode: 'ask', append: true } });
  assert.deepEqual(M.normalizeMfa({ a: { mode: 'none', append: true }, b: { mode: 'ask', append: true } }), { a: { mode: 'none' }, b: { mode: 'ask', append: true } });
});

function fakeNet(requestLine) {
  const written = [];
  const c = new EventEmitter(); c.write = (d) => { written.push(String(d)); }; c.destroy = () => {};
  return { written, net: { createConnection: () => { setImmediate(() => { c.emit('connect'); setImmediate(() => c.emit('data', requestLine)); }); return c; } } };
}

test('append: password and code are concatenated into one password, on the management socket only', async () => {
  const f = fakeNet("Need 'Auth' username/password SC:1,Enter code\n");
  await M.feedManagement(f.net, '/tmp/x.sock', '123456', { append: true, creds: { user: 'ann', pass: 'hunter2' } });
  const out = f.written.join('');
  assert.match(out, /username "Auth" "ann"/);
  assert.match(out, /password "Auth" "hunter2123456"/);
  assert.doesNotMatch(out, /SCRV1/);
});

test('static challenge (not append) still sends SCRV1', async () => {
  const f = fakeNet("Need 'Auth' username/password SC:1,Enter code\n");
  await M.feedManagement(f.net, '/tmp/x.sock', '123456', { creds: { user: 'ann', pass: 'hunter2' } });
  assert.match(f.written.join(''), /SCRV1:/);
});

test('append: password and code never reach spawn argv, and nothing logs them', async () => {
  const PASS = 'p4ss-SECRET'; const CODE = '654321';
  const spawned = []; const logs = [];
  const origLog = console.log, origErr = console.error; console.log = (...a) => logs.push(a.join(' ')); console.error = (...a) => logs.push(a.join(' '));
  let ads; const sock = fakeNet("Need 'Auth' password\n");
  try {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {}; child.exitCode = null;
    const spawn = (file, args) => { spawned.push([file, ...args]); return child; };
    ads = M.codeAdapters({ spawn, which: (b) => (b === 'openvpn' ? '/opt/homebrew/sbin/openvpn' : null), home: '/h', netMod: sock.net,
      readdir: () => ['w.ovpn'], readFile: () => 'remote vpn.example.com 1194\n', tmpdir: require('node:os').tmpdir(), settleMs: 5 });
    await ads.find((a) => a.id === 'openvpn').upWithCode('w', CODE, '', { append: true, pass: PASS });
  } finally { console.log = origLog; console.error = origErr; if (ads) ads.killAll(); }
  assert.match(sock.written.join(''), new RegExp(`password "Auth" "${PASS}${CODE}"`));
  const argv = JSON.stringify(spawned);
  assert.ok(!argv.includes(PASS) && !argv.includes(CODE));
  assert.ok(!logs.join('\n').includes(PASS));
});

test('append survives the authenticator link sync', () => {
  assert.deepEqual(M.syncLink({ p: { mode: 'ask', append: true } }, [{ id: 'k1', vpnProfile: 'p' }]), { p: { mode: 'auth', account: 'k1', append: true } });
});
