// GlobalProtect adapter: node --test app/test/vpn-globalprotect.test.cjs. execFile is mocked: nothing is connected or clicked.
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../src/vpn.js');

const LOG_UP = 'x\nP1 Debug: NetworkConnectionMonitorThread: m_bDisconnect is 0, IsConnected() is 1, IsVPNInRetry() is 0.\n';
const LOG_DOWN = 'x\nP1 Debug: NetworkConnectionMonitorThread: m_bDisconnect is 0, IsConnected() is 0, IsVPNInRetry() is 0.\n';

function fake({ portals = ['sslvpn.example.com'], logs = [LOG_DOWN], texts = '[Connect]\n' } = {}) {
  const calls = []; const opts = []; let li = 0;
  const execFile = (file, args, o, cb) => {
    calls.push(`${file} ${args.slice(file.endsWith('osascript') ? 2 : 0).join('|')}`); opts.push(o);
    if (file.endsWith('plutil')) return cb(null, args[1] === 'PanPortalList' ? JSON.stringify(portals) : '', '');
    if (file.endsWith('tail')) return cb(null, logs[Math.min(li++, logs.length - 1)], '');
    if (file.endsWith('osascript')) return cb(null, args[2] === 'texts' ? texts : 'ok', '');
    return cb(new Error('unexpected'), '', '');
  };
  return { execFile, calls, opts };
}
const O = { sleep: async () => {}, settleMs: 1, tries: 5, exists: () => true };

test('globalprotect: parsers keep portal names and the connected flag only', () => {
  assert.deepEqual(V.parseGpPortals('["SSLVPN.Example.com","x y"]'), ['sslvpn.example.com']);
  assert.deepEqual(V.parseGpPortals('nope'), []);
  assert.equal(V.parseGpState(LOG_UP + LOG_DOWN), 'disconnected');
  assert.equal(V.parseGpState(LOG_DOWN + LOG_UP), 'connected');
  assert.equal(V.parseGpState('nothing'), 'unknown');
  assert.equal(V.gpNeedsLogin('Sign In\n[Cancel]'), true);
  assert.equal(V.gpNeedsLogin('Connected\n[Disconnect]\nsign in'), false);
});

test('globalprotect: not installed means unavailable and no profiles', async () => {
  const { execFile } = fake();
  const a = V.globalprotectAdapter(execFile, { ...O, exists: () => false });
  assert.equal(a.available(), false);
  assert.deepEqual(await a.list(), []);
});

test('globalprotect: profiles are portals and register in createVpn', async () => {
  const { execFile } = fake();
  const ids = (await V.createVpn({ adapters: [V.globalprotectAdapter(execFile, O)] }).list()).map((p) => p.id);
  assert.deepEqual(ids, ['globalprotect:sslvpn.example.com']);
  assert.ok(V.adaptersFor({ execFile, platform: 'darwin', which: () => null }).some((a) => a.id === 'globalprotect'));
});

test('globalprotect: up clicks Connect via the UI script (portal as argv) and polls the log to connected', async () => {
  const { execFile, calls, opts } = fake({ logs: [LOG_DOWN, LOG_DOWN, LOG_UP] });
  await V.globalprotectAdapter(execFile, O).up('sslvpn.example.com');
  assert.ok(calls.some((c) => c === '/usr/bin/osascript connect|sslvpn.example.com'));
  assert.ok(!V.GP_UI_SCRIPT.includes('example.com'));
  const ui = opts.find((o) => o && o.env && o.env.LANG);
  assert.equal(ui.env.LANG, 'en_US.UTF-8'); assert.equal(ui.encoding, 'utf8');
});

test('globalprotect: unknown portal is refused before any UI call', async () => {
  const { execFile, calls } = fake();
  await assert.rejects(V.globalprotectAdapter(execFile, O).up('evil.example.org'), /portal not found/);
  assert.ok(!calls.some((c) => c.includes('osascript')));
});

test('globalprotect: already connected is a no-op', async () => {
  const { execFile, calls } = fake({ logs: [LOG_UP] });
  await V.globalprotectAdapter(execFile, O).up('sslvpn.example.com');
  assert.ok(!calls.some((c) => c.includes('osascript')));
});

test('globalprotect: a sign-in page returns (needs-login) and status stays connecting', async () => {
  const { execFile } = fake({ logs: [LOG_DOWN], texts: 'Sign In\n[Cancel]\n' });
  const a = V.globalprotectAdapter(execFile, { ...O, tries: 8 });
  await a.up('sslvpn.example.com');
  assert.equal(await a.status('sslvpn.example.com'), 'connecting');
});

test('globalprotect: no login prompt and no tunnel times out with a clear error', async () => {
  const { execFile } = fake({ logs: [LOG_DOWN], texts: '[Connect]\n' });
  await assert.rejects(V.globalprotectAdapter(execFile, { ...O, tries: 5 }).up('sslvpn.example.com'), /not connected after/);
});

test('globalprotect: down clicks Disconnect only when connected; status follows the log', async () => {
  const f = fake({ logs: [LOG_UP] });
  const a = V.globalprotectAdapter(f.execFile, O);
  assert.equal(await a.status('sslvpn.example.com'), 'connected');
  await a.down('sslvpn.example.com');
  assert.ok(f.calls.some((c) => c === '/usr/bin/osascript disconnect|sslvpn.example.com'));
  const g = fake({ logs: [LOG_DOWN] });
  await V.globalprotectAdapter(g.execFile, O).down('sslvpn.example.com');
  assert.ok(!g.calls.some((c) => c.includes('osascript')));
});

// ---- login (password / password+OTP / OTP): the secret only ever reaches the filler's stdin
const AUTH = require('../src/vpn-auth.js');
const MFA = require('../src/vpn-mfa.js');
const PW = 'pw-' + 'canary-Z9';      // built at runtime: no secret literal in the repo
const CODE = '482913';

function fakeLogin({ texts }) {
  const calls = []; const stdin = []; let n = 0;
  const execFile = (file, args, o, cb) => {
    calls.push([file, ...args].join(' ') + ' ' + JSON.stringify(o && o.env ? Object.keys(o) : []));
    if (file.endsWith('plutil')) return cb(null, args[1] === 'PanPortalList' ? '["sslvpn.example.com"]' : '', '');
    if (file.endsWith('tail')) return cb(null, n++ > 6 ? LOG_UP : LOG_DOWN, '');
    if (file.endsWith('osascript')) {
      const isFill = args[0] === '-l';
      cb(null, isFill ? 'ok' : (args[2] === 'texts' ? texts : 'ok'), '');
      return isFill ? { stdin: { on() {}, end: (d) => stdin.push(d) } } : undefined;
    }
    return cb(new Error('unexpected'), '', '');
  };
  return { execFile, calls, stdin };
}
const profile = { id: 'globalprotect:sslvpn.example.com', name: 'sslvpn.example.com' };
const brokerOf = (answers, asked) => ({ askCode: async (r) => { asked.push(r.kind); const a = answers.shift(); return a; } });

test('globalprotect login: password prompt is asked via the secure card and filled over stdin only', async () => {
  const f = fakeLogin({ texts: '{password-field}\n[Sign In]\n' });
  const a = V.globalprotectAdapter(f.execFile, { ...O, tries: 8 });
  const asked = []; const saved = [];
  const vpn = { adapterOf: () => a, up: (_p) => a.up(profile.name), status: (q) => a.status(q.name), codeFor: async () => null };
  const r = await MFA.upWithMfa(profile, { vpn, getMfa: () => ({}), authMode: () => 'password', broker: brokerOf([{ status: 'ok', code: PW, remember: true }], asked), secrets: { load: async () => null, save: async (id, v) => { saved.push([id, v]); }, remove: async () => {} }, sleep: async () => {}, pollMs: 1 });
  assert.equal(r.ok, true); assert.deepEqual(asked, ['password']);
  assert.deepEqual(f.stdin, [PW + '\n']);                                    // only stdin carries it
  assert.deepEqual(saved, [[profile.id, PW]]);                        // opt-in remember went to the injected sealed store
  assert.ok(!f.calls.join('\n').includes(PW)); assert.ok(!JSON.stringify(r).includes(PW));
});

test('globalprotect login: password+OTP is one concatenated stdin line; the saved password skips the prompt', async () => {
  const f = fakeLogin({ texts: '{password-field}\n' });
  const a = V.globalprotectAdapter(f.execFile, { ...O, tries: 8 });
  const asked = [];
  const vpn = { adapterOf: () => a, up: () => a.up(profile.name), status: (q) => a.status(q.name), codeFor: async () => null };
  const r = await MFA.upWithMfa(profile, { vpn, getMfa: () => ({}), authMode: () => 'password-otp', broker: brokerOf([{ status: 'ok', code: CODE }], asked), secrets: { load: async () => PW, save: async () => { throw new Error('must not save'); }, remove: async () => {} }, sleep: async () => {}, pollMs: 1 });
  assert.equal(r.ok, true); assert.deepEqual(asked, ['code']);
  assert.deepEqual(f.stdin, [PW + CODE + '\n']);
  assert.ok(!f.calls.join('\n').includes(PW) && !f.calls.join('\n').includes(CODE));
});

test('globalprotect login: authenticator code (otpFor) is used without asking; otp mode fills only the code', async () => {
  const stdin = []; const asked = [];
  const r = await AUTH.login(profile, 'otp', { fill: async (_n, s) => { stdin.push(s); } }, { broker: brokerOf([], asked), otpFor: async () => CODE });
  assert.equal(r.ok, true); assert.deepEqual(stdin, [CODE]); assert.deepEqual(asked, []);
});

test('globalprotect login: saved mode and SAML ask nothing; a cancelled card fills nothing', async () => {
  let filled = 0;
  assert.equal((await AUTH.login(profile, 'saved', { fill: async () => { filled++; } }, {})).skipped, true);
  const r = await AUTH.login(profile, 'password', { fill: async () => { filled++; } }, { broker: brokerOf([{ status: 'cancelled' }], []) });
  assert.equal(r.ok, false); assert.equal(filled, 0);
  assert.equal(V.gpLoginKind('Sign in with your browser\n[Cancel]'), 'saml');
  assert.equal(V.gpLoginKind('{password-field}'), 'password');
});

test('globalprotect login: a malformed password is refused by the broker, argv never holds data', () => {
  assert.equal(AUTH.validPassword('a\nb'), false); assert.equal(AUTH.validPassword(''), false); assert.equal(AUTH.validOtp('12'), false);
  assert.ok(!V.GP_FILL_SCRIPT.includes('argv'));
  assert.deepEqual(AUTH.normalizeAuth({ a: { mode: 'otp' }, b: 'bogus', c: 'saved' }), { a: 'otp' });
  assert.equal(AUTH.authModeOf({}, 'x'), 'saved');
  assert.deepEqual(AUTH.withAuthMode({ a: 'otp' }, 'a', 'saved'), {});
});

test('broker: password kind accepts any single line and honours remember only when offered', async () => {
  const sent = []; const b = MFA.createCodeBroker({ send: (c, r) => sent.push([c, r]), newId: () => 'i1', setTimeout: () => 0, clearTimeout: () => {} });
  const p = b.askCode({ profile, tab: 't', kind: 'password', canRemember: true });
  assert.equal(sent[0][1].kind, 'password'); assert.equal(b.submit('i1', 'a\nb'), false);
  assert.equal(b.submit('i1', 'plain pass', true), true);
  assert.deepEqual(await p, { status: 'ok', code: 'plain pass', remember: true });
});
