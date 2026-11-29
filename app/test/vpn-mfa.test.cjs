// VPN MFA: node --test app/test/vpn-mfa.test.cjs. Everything is mocked: no VPN client runs, no VPN is connected.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const V = require('../src/vpn.js');
const M = require('../src/vpn-mfa.js');
const CLI = require('../src/vpn-cli.js');

const CODE = '734981';
const prof = { id: 'openfortivpn:work', adapter: 'openfortivpn', name: 'work' };

/** A broker whose renderer answers on demand. */
function rig(opts = {}) {
  const sent = []; const timers = [];
  const broker = M.createCodeBroker({ send: (ch, p) => sent.push([ch, p]), newId: () => 'r1', native: opts.native, closeNative: opts.closeNative,
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.dead = true; } });
  return { broker, sent, timers, fire: (ms) => timers.filter((t) => t.ms === ms && !t.dead).forEach((t) => t.fn()) };
}

test('modes: new profiles ask; auth needs an account; no secrets stored', () => {
  assert.deepEqual(M.modeOf(undefined, 'x'), { mode: 'ask' });
  assert.deepEqual(M.normalizeMfa({ a: { mode: 'none' }, b: { mode: 'auth' }, c: { mode: 'auth', account: 'k1' }, d: { mode: 'zzz' } }), { a: { mode: 'none' }, c: { mode: 'auth', account: 'k1' }, d: { mode: 'ask' } });
  assert.deepEqual(M.withMode({}, 'p', 'auth', 'k9'), { p: { mode: 'auth', account: 'k9' } });
});

test('card flow: request -> shown -> submit resolves with the code for main only; the card is told to close', async () => {
  const { broker, sent } = rig();
  const p = broker.askCode({ profile: prof, tab: 't1' });
  assert.equal(sent[0][0], 'vpn:codeRequest');
  assert.deepEqual(Object.keys(sent[0][1]).sort(), ['canRemember', 'config', 'expiresAt', 'host', 'id', 'kind', 'profile', 'profileId', 'tab']);
  assert.equal(broker.shown('r1'), true);
  assert.equal(broker.submit('r1', 'abc'), false);   // malformed: the card stays
  assert.equal(broker.open().length, 1);
  assert.equal(broker.submit('r1', CODE), true);
  assert.deepEqual(await p, { status: 'ok', code: CODE });
  assert.equal(sent.at(-1)[0], 'vpn:codeDone');
  assert.equal(JSON.stringify(sent).includes(CODE), false, 'the code is never sent back to the renderer');
});

test('cancel and 120 s timeout', async () => {
  let r = rig(); let p = r.broker.askCode({ profile: prof, tab: 't' });
  r.broker.cancel('r1'); assert.deepEqual(await p, { status: 'cancelled' });
  r = rig(); p = r.broker.askCode({ profile: prof, tab: 't' });
  assert.ok(r.timers.some((t) => t.ms === 120000));
  r.fire(120000); assert.deepEqual(await p, { status: 'timeout' });
  assert.equal(r.broker.submit('r1', CODE), false, 'a late code is refused');
});

test('no chat shows the card: the native window opens; a chat that shows it suppresses it', async () => {
  let opened = 0;
  let r = rig({ native: async () => { opened++; } });
  r.broker.askCode({ profile: prof, tab: 'none' }); r.fire(1500); assert.equal(opened, 1);
  r = rig({ native: async () => { opened++; } });
  r.broker.askCode({ profile: prof, tab: 't' }); r.broker.shown('r1'); r.fire(1500); assert.equal(opened, 1);
});

/** A fake child process that records argv and stdin. */
function fakeSpawn() {
  const calls = [];
  const spawn = (file, args) => {
    const c = new EventEmitter(); c.exitCode = null; c.kill = () => { c.exitCode = 0; };
    let data = ''; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = new EventEmitter(); c.stdin.end = (d) => { data += d || ''; }; calls.push({ file, args, stdin: () => data, child: c });
    return c;
  };
  return { spawn, calls };
}
const which = (b) => ({ openfortivpn: '/bin/openfortivpn', openconnect: '/bin/openconnect' }[b] || null);

test('adapters feed the code on stdin, never argv; only existing binaries are listed', async () => {
  const { spawn, calls } = fakeSpawn();
  const ads = M.codeAdapters({ spawn, which, settleMs: 0, home: '/h', readFile: () => 'host vpn.example.com\n', readdir: (d) => (d.includes('openfortivpn') ? ['work.conf'] : d.includes('openconnect') ? ['corp.conf'] : []) });
  assert.deepEqual(ads.map((a) => a.id), ['openfortivpn', 'openconnect']);   // no openvpn binary
  for (const a of ads) {
    const [name] = await a.list();
    await a.upWithCode(name, CODE);
    const c = calls.at(-1);
    assert.equal(c.args.join(' ').includes(CODE), false, `${a.id}: code not in argv`);
    assert.equal(c.stdin(), `${CODE}\n`, `${a.id}: code on stdin`);
    assert.equal(await a.status(name), 'connecting');   // alive, but no "tunnel up" output yet
    c.child.stdout.emit('data', 'Tunnel is up and running.');
    assert.equal(await a.status(name), 'connected');
    await a.down(name); assert.equal(await a.status(name), 'disconnected');
  }
});

test('openvpn gets the code over the management socket, not argv', async () => {
  const sent = []; const calls = [];
  const netMod = { createConnection: () => { const c = new EventEmitter(); c.write = (d) => { sent.push(d); }; c.destroy = () => {}; setTimeout(() => { c.emit('connect'); setTimeout(() => c.emit('data', "PASSWORD:Need 'Auth' username/password\n"), 5); }, 0); return c; } };
  const spawn = (file, args) => { calls.push(args); const c = new EventEmitter(); c.exitCode = null; return c; };
  const ads = M.codeAdapters({ spawn, which: (b) => (b === 'openvpn' ? '/bin/openvpn' : null), home: '/h', readFile: () => 'host vpn.example.com\n', readdir: (d) => (d.endsWith('/openvpn') ? ['hq.ovpn'] : []), netMod, tmpdir: require('node:os').tmpdir() });
  await ads[0].upWithCode('hq', CODE);
  assert.equal(calls[0].join(' ').includes(CODE), false);
  assert.ok(sent.join('').includes(CODE));
});

function flow(over = {}) {
  const log = []; const out = [];
  const ad = { id: 'openfortivpn', acceptsCode: true, upWithCode: async (n, c) => { log.push(['upWithCode', c]); } };
  const vpn = { adapterOf: () => over.adapter || ad, status: async () => over.status || 'connected', up: async () => { log.push(['up']); }, codeFor: async () => over.auth ?? null };
  return { log, out, vpn, ad };
}

test('up with mode ask: the code reaches the adapter but never the result, error text or logs', async () => {
  const lines = []; const orig = { log: console.log, err: console.error }; console.log = (...a) => lines.push(a.join(' ')); console.error = (...a) => lines.push(a.join(' '));
  try {
    const f = flow(); const { broker } = rig();
    const done = V.runCommand({ action: 'up', profile: 'work' }, { vpn: { ...f.vpn, resolve: async () => prof, list: async () => [prof] }, ask: async () => true, getConsent: () => [prof.id], setConsent() {},
      mfa: (p) => M.upWithMfa(p, { vpn: f.vpn, getMfa: () => ({}), broker, tab: 't' }) });
    await new Promise((r) => setImmediate(r)); broker.submit('r1', CODE);
    const r = await done;
    assert.deepEqual(f.log, [['upWithCode', CODE]]);
    assert.deepEqual(r, { ok: true, text: 'openfortivpn:work: connected' });
    assert.equal(JSON.stringify(r).includes(CODE), false);
    // through the CLI: captured output
    const io = { out: (s) => lines.push(s), err: (s) => lines.push(s) };
    await CLI.main(['up', 'work'], { AGENT_OFFICE_VPN_SOCKET: 's', AGENT_OFFICE_VPN_TOKEN: 't' }, io, { call: async () => r });
    assert.equal(lines.join('\n').includes(CODE), false);
  } finally { console.log = orig.log; console.error = orig.err; }
});

test('cancel and timeout reach the CLI as plain words, and nothing is connected', async () => {
  for (const [how, word] of [['cancel', 'cancelled'], ['timeout', 'timeout']]) {
    const f = flow(); const r = rig();
    const p = M.upWithMfa(prof, { vpn: f.vpn, getMfa: () => ({}), broker: r.broker, tab: 't' });
    if (how === 'cancel') r.broker.cancel('r1'); else r.fire(120000);
    const res = await p;
    assert.equal(res.ok, false); assert.ok(res.error.endsWith(word)); assert.deepEqual(f.log, []);
  }
});

test('mode none connects without a code; auth feeds codeFor with no card', async () => {
  let f = flow(); const r = rig();
  await M.upWithMfa(prof, { vpn: f.vpn, getMfa: () => ({ [prof.id]: { mode: 'none' } }), broker: r.broker, tab: 't' });
  assert.deepEqual(f.log, [['up']]); assert.equal(r.sent.length, 0);
  f = flow({ auth: '112233' });
  const res = await M.upWithMfa(prof, { vpn: f.vpn, getMfa: () => ({ [prof.id]: { mode: 'auth', account: 'k' } }), broker: r.broker, tab: 't' });
  assert.deepEqual(f.log, [['upWithCode', '112233']]); assert.equal(r.sent.length, 0); assert.equal(JSON.stringify(res).includes('112233'), false);
  f = flow({ auth: null });
  assert.equal((await M.upWithMfa(prof, { vpn: f.vpn, getMfa: () => ({ [prof.id]: { mode: 'auth', account: 'k' } }), broker: r.broker, tab: 't' })).ok, false);
});

test('scutil (FortiClient): no card; starts, waits for the person, reports connected or timeout', async () => {
  const sc = { id: 'scutil' }; const p = { id: 'scutil:Forti', name: 'Forti' };
  let n = 0; let clock = 0; const r = rig(); let ups = 0;
  const vpn = { adapterOf: () => sc, up: async () => { ups++; }, status: async () => (++n >= 3 ? 'connected' : 'connecting') };
  const ok = await M.upWithMfa(p, { vpn, getMfa: () => ({}), broker: r.broker, tab: 't', sleep: async () => { clock += 2000; }, now: () => clock });
  assert.equal(ok.ok, true); assert.ok(ok.text.includes('waiting for you to enter the code in FortiClient')); assert.ok(ok.text.endsWith('connected')); assert.equal(ups, 1); assert.equal(r.sent.length, 0);
  clock = 0;
  const bad = await M.upWithMfa(p, { vpn: { ...vpn, status: async () => 'connecting' }, getMfa: () => ({}), broker: r.broker, tab: 't', sleep: async () => { clock += 2000; }, now: () => clock });
  assert.equal(bad.ok, false); assert.ok(bad.error.endsWith('timeout')); assert.ok(clock >= 120000);
});

test('first consent can pick the mode; existing boolean ask still works', async () => {
  const modes = []; const base = { vpn: { resolve: async () => prof, up: async () => {}, status: async () => 'connected' }, getConsent: () => [], setConsent() {} };
  await V.runCommand({ action: 'up', profile: 'work' }, { ...base, ask: async () => ({ allow: true, mode: 'none' }), setMfaMode: (id, m) => modes.push([id, m]) });
  assert.deepEqual(modes, [[prof.id, 'none']]);
  assert.equal((await V.runCommand({ action: 'up', profile: 'work' }, { ...base, ask: async () => false })).ok, false);
});

const adapters = (spawn, over = {}) => M.codeAdapters({ spawn, which, settleMs: 0, home: '/h', readFile: () => 'host vpn.example.com\n', readdir: (d) => (d.includes('openfortivpn') ? ['work.conf'] : []), ...over });

test('a spawn error rejects cleanly and does not throw out of the process', async () => {
  const thrower = () => { throw new Error('ENOENT'); };
  await assert.rejects(adapters(thrower)[0].upWithCode('work', CODE), /could not start/);
  const { spawn, calls } = fakeSpawn();
  const p = adapters(spawn)[0].upWithCode('work', CODE);
  calls[0].child.emit('error', new Error('EACCES'));
  await assert.rejects(p, /could not start/);
});

test('a child that exits early is never reported connected', async () => {
  const { spawn, calls } = fakeSpawn(); const ad = adapters(spawn)[0];
  const p = ad.upWithCode('work', CODE); calls[0].child.emit('exit', 1);
  await assert.rejects(p, /exited \(code 1\)/);
  assert.equal(await ad.status('work'), 'disconnected');
});

test('openvpn: the management hold is released without a code when none is needed', async () => {
  const sent = [];
  const netMod = { createConnection: () => { const c = new EventEmitter(); c.write = (d) => { sent.push(d); }; c.destroy = () => {}; setTimeout(() => { c.emit('connect'); setTimeout(() => c.emit('data', '>HOLD:Waiting for hold release:0\n'), 1); }, 1); return c; } };
  const { spawn } = fakeSpawn();
  const ads = M.codeAdapters({ spawn, which: (b) => (b === 'openvpn' ? '/bin/openvpn' : null), settleMs: 0, home: '/h', readFile: () => 'host vpn.example.com\n', readdir: (d) => (d.endsWith('/openvpn') ? ['hq.ovpn'] : []), netMod, tmpdir: require('node:os').tmpdir() });
  await ads[0].up('hq');
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(sent.join('').includes('hold release'), sent.join('|'));
});

test('killAll terminates every child client (used on quit)', async () => {
  const { spawn, calls } = fakeSpawn(); const ads = adapters(spawn);
  await ads[0].upWithCode('work', CODE);
  assert.equal(calls[0].child.exitCode, null);
  ads.killAll();
  assert.equal(calls[0].child.exitCode, 0);
});

test('the account link is the single source of truth for mode auth', () => {
  const raw = { 'p:a': { mode: 'auth', account: 'x' }, 'p:b': { mode: 'none' } };
  assert.deepEqual(M.syncLink(raw, [{ id: 'y', vpnProfile: 'p:b' }]), { 'p:a': { mode: 'ask' }, 'p:b': { mode: 'auth', account: 'y' } });
  assert.deepEqual(M.syncLink({}, [{ id: 'x', vpnProfile: 'p:a' }]), { 'p:a': { mode: 'auth', account: 'x' } });
});

test('tampered settings are rejected by the seal; a missing key trusts nothing', () => {
  const S = require('../src/vpn-seal.js');
  const seal = S.createSeal(() => Buffer.from('k'.repeat(32)));
  const mac = seal.sign('consent', ['p:a#h1']);
  assert.deepEqual(S.trusted(seal, 'consent', ['p:a#h1'], mac, [], (v) => !v.length), ['p:a#h1']);
  assert.deepEqual(S.trusted(seal, 'consent', ['p:evil#h1'], mac, [], (v) => !v.length), []);   // edited state.json
  assert.deepEqual(S.trusted(seal, 'consent', ['p:a#h1'], '', [], (v) => !v.length), []);
  assert.deepEqual(S.trusted(S.createSeal(() => null), 'consent', ['p:a#h1'], mac, [], (v) => !v.length), []);
});

test('the sealed authenticator list: tampered links and Touch ID flags fall back to locked and unlinked', () => {
  const S = require('../src/vpn-seal.js');
  const seal = S.createSeal(() => Buffer.from('k'.repeat(32)));
  const list = [{ id: 'a', vpnProfile: 'p:x', requireTouchId: false }, { id: 'b', vpnProfile: '', requireTouchId: true }];
  const mac = S.signMeta(seal, list);
  assert.deepEqual(S.guardMeta(seal, list, mac), list);
  const forged = list.map((m) => ({ ...m, requireTouchId: false }));            // all Touch ID off: the old bypass
  assert.deepEqual(S.guardMeta(seal, forged, mac).map((m) => m.requireTouchId), [true, true]);
  const linked = [{ ...list[0], vpnProfile: 'p:evil' }, list[1]];                // an agent links an account to a consented profile
  assert.deepEqual(S.guardMeta(seal, linked, mac).map((m) => m.vpnProfile), ['', '']);
  assert.deepEqual(S.guardMeta(seal, list, ''), S.guardMeta(seal, list, 'nope'));
  assert.equal(S.guardMeta(seal, list, '').every((m) => m.requireTouchId && !m.vpnProfile), true);
  assert.deepEqual(S.guardMeta(seal, [], ''), []);
});

test('config swap during the prompt: the client starts from a private 0600 copy and a changed config is refused', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  let text = 'host vpn.example.com\n'; const { spawn, calls } = fakeSpawn();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-test-'));
  const ad = M.codeAdapters({ spawn, which, settleMs: 0, home: '/h', tmpdir: tmp, readFile: () => text, readdir: (d) => (d.includes('openfortivpn') ? ['work.conf'] : []) })[0];
  const approved = M.hashOf(text);
  await ad.upWithCode('work', CODE, approved);
  const used = calls[0].args[1];
  assert.notEqual(used, '/h/.config/openfortivpn/work.conf');
  assert.equal(fs.readFileSync(used, 'utf8'), text);
  assert.equal(fs.statSync(used).mode & 0o777, 0o600);
  calls[0].child.emit('exit', 0);                                               // the connection ended: the copy is deleted
  assert.equal(fs.existsSync(used), false);
  text = 'host evil.example.com\n';                                             // swapped after the approval
  await assert.rejects(ad.upWithCode('work', CODE, approved), /changed after you approved/);
  assert.equal(calls.length, 1);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('revoking the last consent really removes it from the state file (no resurrection by the disk merge)', () => {
  const P = require('../src/projects.js');
  const prev = { vpnConsent: ['p:a#h'], vpnConsentMac: 'm', vpnMfa: { 'p:a': { mode: 'none' } }, vpnMfaMac: 'm', authenticator: [{ id: 'a' }], authenticatorMac: 'm' };
  const out = P.stateFile(prev, { projects: [] });
  for (const k of Object.keys(prev)) assert.equal(out[k], undefined, k);
  assert.equal(JSON.parse(JSON.stringify(out)).vpnConsent, undefined);
});

test('"Connected as" is not enough; the line printed after the tun setup is', () => {
  assert.equal(M.UP_MARKERS.test('Connected as 10.0.0.2 (via SSL), using SSL'), false);
  assert.equal(M.UP_MARKERS.test('Configured as 10.0.0.2, with SSL connected and DTLS connected'), true);
});

test('the native code window is closed when the request times out; only our own windows may answer', async () => {
  const closed = []; const r = rig({ closeNative: (id) => closed.push(id) });
  const p = r.broker.askCode({ profile: prof, tab: 't' }); r.fire(120000);
  assert.equal((await p).status, 'timeout'); assert.deepEqual(closed, ['r1']);
  const mine = {}, other = {};
  assert.equal(M.senderAllowed(mine, [null, mine]), true);
  assert.equal(M.senderAllowed(other, [null, mine]), false);
  assert.equal(M.senderAllowed(undefined, [undefined]), false);
});

test('killAll removes the private copies and the sweep clears leftovers only under the app temp root', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { spawn, calls } = fakeSpawn();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-test-'));
  const ad = M.codeAdapters({ spawn, which, settleMs: 0, home: '/h', tmpdir: tmp, readFile: () => 'host vpn.example.com\n', readdir: (d) => (d.includes('openfortivpn') ? ['work.conf'] : []) });
  await ad[0].upWithCode('work', CODE, M.hashOf('host vpn.example.com\n'));
  const used = calls[0].args[1];
  assert.ok(used.startsWith(path.join(tmp, M.TEMP_ROOT) + path.sep));            // one app-owned root
  assert.equal(fs.existsSync(used), true);
  ad.killAll();                                                                  // quit while connected: gone synchronously
  assert.equal(fs.existsSync(used), false);
  // crash leftovers: the sweep removes the app root, never foreign files next to it
  fs.mkdirSync(path.join(tmp, M.TEMP_ROOT, 'ao-cfg-old'), { recursive: true });
  fs.writeFileSync(path.join(tmp, M.TEMP_ROOT, 'ao-cfg-old', 'x.conf'), 'password = secret');
  fs.mkdirSync(path.join(tmp, 'ao-cfg-foreign')); fs.writeFileSync(path.join(tmp, 'keep.txt'), 'k');
  M.sweepTemp(tmp);
  assert.equal(fs.existsSync(path.join(tmp, M.TEMP_ROOT)), false);
  assert.equal(fs.existsSync(path.join(tmp, 'ao-cfg-foreign')), true);
  assert.equal(fs.existsSync(path.join(tmp, 'keep.txt')), true);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('an unreadable config fails closed with a clear message; openvpn included files are part of the hash', async () => {
  const { spawn } = fakeSpawn();
  const unreadable = M.codeAdapters({ spawn, which, settleMs: 0, home: '/h', readFile: () => { throw new Error('EACCES'); }, readdir: (d) => (d.includes('openfortivpn') ? ['work.conf'] : []) })[0];
  await assert.rejects(unreadable.upWithCode('work', CODE, ''), /readable by your user/);
  let creds = 'alice\nhunter2\n';
  const read = (f) => (f.endsWith('auth.txt') ? creds : 'remote vpn.example.com\nauth-user-pass auth.txt\n');
  const ov = () => M.codeAdapters({ spawn, which: (b) => (b === 'openvpn' ? '/bin/openvpn' : null), home: '/h', readFile: read, readdir: (d) => (d.endsWith('/openvpn') ? ['hq.ovpn'] : []) })[0];
  const before = (await ov().describe('hq')).hash;
  creds = 'alice\nother\n';
  const after = (await ov().describe('hq')).hash;
  assert.notEqual(before, after);
});

test('resealMeta re-seals the locked list after a lost key and leaves a valid seal alone', () => {
  const S = require('../src/vpn-seal.js');
  const list = [{ id: 'a', vpnProfile: 'p:x', requireTouchId: false }];
  const oldSeal = S.createSeal(() => Buffer.from('o'.repeat(32)));
  const mac = S.signMeta(oldSeal, list);
  const newSeal = S.createSeal(() => Buffer.from('n'.repeat(32)));                // the key was lost and regenerated
  assert.equal(S.resealMeta(oldSeal, list, mac), null);                            // valid seal: nothing to do
  const re = S.resealMeta(newSeal, list, mac);
  assert.deepEqual(re.list, [{ id: 'a', vpnProfile: '', requireTouchId: true }]);  // locked and unlinked, but sealed again
  assert.deepEqual(S.guardMeta(newSeal, re.list, re.mac), re.list);
  assert.equal(S.resealMeta(newSeal, [], ''), null);
});

test('forticlient adapter: no card; starts, waits for the person, reports connected', async () => {
  const p = { id: 'forticlient:VPN', name: 'VPN' }; let ups = 0, n = 0;
  const deps = { getMfa: () => ({ [p.id]: { mode: 'ask' } }), vpn: { adapterOf: () => ({ id: 'forticlient' }), up: async () => { ups++; }, status: async () => (++n > 1 ? 'connected' : 'connecting') }, sleep: async () => {}, pollMs: 0 };
  const r = await M.upWithMfa(p, deps, {});
  assert.equal(r.ok, true); assert.ok(r.text.endsWith('connected')); assert.equal(ups, 1);
});
