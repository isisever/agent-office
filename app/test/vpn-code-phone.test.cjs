'use strict';
// A phone answers a pending VPN code request: state carries no secrets, submit is one-shot, validated, and never logged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const VMFA = require('../src/vpn-mfa.js');
const W = require('../src/link-wire.js');

const CODE = '482913';
const PROFILE = { id: 'corp', name: 'Corp VPN' };

function setup(extra = {}) {
  const sent = [], changes = [];
  const broker = VMFA.createCodeBroker({ send: (ch, p) => sent.push([ch, p]), onChange: () => changes.push(VMFA.phoneVpnAsks(broker.open(), 0)), newId: () => 'req1', timeoutMs: 60000, setTimeout: () => 0, clearTimeout: () => {}, ...extra });
  return { broker, sent, changes };
}

test('pending request is exposed without secrets and tells the sink on change', async () => {
  const { broker, changes } = setup();
  const p = broker.askCode({ profile: PROFILE, tab: 'tab1', info: { host: 'vpn.example.com', config: '/secret/path.conf' } });
  const view = VMFA.phoneVpnAsks(broker.open(), 0);
  assert.equal(view.length, 1);
  assert.deepEqual(Object.keys(view[0]).sort(), ['expiresAt', 'id', 'kind', 'profile']);
  assert.equal(view[0].profile, 'Corp VPN');
  assert.ok(!JSON.stringify(view).includes('vpn.example.com') && !JSON.stringify(view).includes('/secret'));
  assert.equal(changes.length, 1);
  broker.cancel('req1');
  await p;
  assert.equal(changes.at(-1).length, 0);
});

test('submit from the phone answers the request, closes the Mac card and is one-shot', async () => {
  const closed = [];
  const { broker, sent, changes } = setup({ closeNative: (id) => closed.push(id) });
  const p = broker.askCode({ profile: PROFILE, tab: 't' });
  assert.equal(VMFA.submitFromPhone(broker, 'req1', CODE, 0), 'ok');
  assert.deepEqual(await p, { status: 'ok', code: CODE });
  assert.ok(sent.some(([ch, m]) => ch === 'vpn:codeDone' && m.id === 'req1'));   // the chat card closes
  assert.deepEqual(closed, ['req1']);                                            // and the native window
  assert.equal(changes.at(-1).length, 0);                                         // the phone's list empties
  assert.equal(VMFA.submitFromPhone(broker, 'req1', CODE, 0), 'request-gone');   // one-shot
});

test('wrong id, expired and malformed code are refused and keep the request', async () => {
  const { broker } = setup();
  const p = broker.askCode({ profile: PROFILE, tab: 't' });
  const exp = broker.open()[0].expiresAt;
  assert.equal(VMFA.submitFromPhone(broker, 'nope', CODE, 0), 'request-gone');
  assert.equal(VMFA.submitFromPhone(broker, 'req1', CODE, exp + 1), 'request-gone');
  assert.equal(VMFA.submitFromPhone(broker, 'req1', 'abc', 0), 'failed');
  assert.deepEqual(VMFA.phoneVpnAsks(broker.open(), exp + 1), []);   // an expired request is not offered
  assert.equal(broker.open().length, 1);
  broker.cancel('req1');
  await p;
});

test('a password request is answered too, and never remembered from the phone', async () => {
  const { broker } = setup();
  const p = broker.askCode({ profile: PROFILE, tab: 't', kind: 'password', canRemember: true });
  assert.equal(VMFA.phoneVpnAsks(broker.open(), 0)[0].kind, 'password');
  assert.equal(VMFA.submitFromPhone(broker, 'req1', 'Pa55word!x', 0), 'ok');
  assert.deepEqual(await p, { status: 'ok', code: 'Pa55word!x' });
});

test('the code is never logged, returned or put in the state', async () => {
  const seen = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info, out: process.stdout.write, err: process.stderr.write };
  const grab = (...a) => { seen.push(a.map(String).join(' ')); return true; };
  console.log = console.error = console.warn = console.info = grab;
  process.stdout.write = process.stderr.write = grab;
  let ret, state;
  try {
    const { broker } = setup();
    const p = broker.askCode({ profile: PROFILE, tab: 't' });
    state = JSON.stringify(VMFA.phoneVpnAsks(broker.open(), 0));
    ret = VMFA.submitFromPhone(broker, 'req1', CODE, 0);
    await p;
  } finally {
    Object.assign(console, { log: orig.log, error: orig.error, warn: orig.warn, info: orig.info });
    process.stdout.write = orig.out; process.stderr.write = orig.err;
  }
  assert.equal(ret, 'ok');
  assert.ok(!ret.includes(CODE) && !state.includes(CODE));
  assert.ok(!seen.join('\n').includes(CODE));
});

test('wire: ctl-vpn-code and ctl-vpn-state validate, drop extras and refuse bad input', () => {
  assert.deepEqual(W.validateCtl({ t: 'ctl-vpn-code', id: 'a1', req: 'req1', code: CODE, extra: 1 }), { t: 'ctl-vpn-code', id: 'a1', req: 'req1', code: CODE });
  assert.equal(W.validateCtl({ t: 'ctl-vpn-code', id: 'a1', req: 'req1', code: '' }), null);
  assert.equal(W.validateCtl({ t: 'ctl-vpn-code', id: 'a1', req: 'bad id', code: CODE }), null);
  assert.equal(W.validateCtl({ t: 'ctl-vpn-code', id: 'a1', req: 'r', code: 'x'.repeat(257) }), null);
  const st = W.validateCtl({ t: 'ctl-vpn-state', at: 5, reqs: [{ id: 'r1', profile: 'Corp', kind: 'code', expiresAt: 99, code: CODE, host: 'h' }] });
  assert.deepEqual(st.reqs, [{ id: 'r1', profile: 'Corp', kind: 'code', expiresAt: 99 }]);
  assert.equal(W.validateCtl({ t: 'ctl-vpn-state', at: 5, reqs: [{ id: 'r1', profile: 'Corp', kind: 'other', expiresAt: 99 }] }), null);
  assert.deepEqual(W.validateCtl({ t: 'ctl-ack', id: 'a1', op: 'vpn-code', status: 'done' }), { t: 'ctl-ack', id: 'a1', op: 'vpn-code', status: 'done' });
});

test('main.js feeds the phone through the same broker, and the helper does not log', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /ctlVpnCode: \(req, code\) => VMFA\.submitFromPhone\(vpnBroker, req, code\)/);
  assert.match(src, /onChange: \(\) => ctlVpnSink/);
  const fn = fs.readFileSync(path.join(__dirname, '..', 'src', 'vpn-mfa.js'), 'utf8').match(/function submitFromPhone[\s\S]*?\n}\n/)[0];
  assert.ok(!/console\.|log\(/.test(fn));
});

test('cancel from the phone is one-shot and id-checked, and resolves the request as cancelled', async () => {
  const closed = [];
  const { broker, changes } = setup({ closeNative: (id) => closed.push(id) });
  const p = broker.askCode({ profile: PROFILE, tab: 't' });
  assert.equal(VMFA.cancelFromPhone(broker, 'nope', 0), 'request-gone');
  assert.equal(broker.open().length, 1);
  assert.equal(VMFA.cancelFromPhone(broker, 'req1', 0), 'ok');
  assert.deepEqual(await p, { status: 'cancelled' });
  assert.deepEqual(closed, ['req1']);
  assert.equal(changes.at(-1).length, 0);
  assert.equal(VMFA.cancelFromPhone(broker, 'req1', 0), 'request-gone');
  assert.equal(VMFA.submitFromPhone(broker, 'req1', CODE, 0), 'request-gone');
  assert.deepEqual(W.validateCtl({ t: 'ctl-vpn-cancel', id: 'a1', req: 'req1', x: 1 }), { t: 'ctl-vpn-cancel', id: 'a1', req: 'req1' });
  assert.equal(W.validateCtl({ t: 'ctl-vpn-cancel', id: 'a1' }), null);
  assert.deepEqual(W.validateCtl({ t: 'ctl-ack', id: 'a1', op: 'vpn-cancel', status: 'done' }), { t: 'ctl-ack', id: 'a1', op: 'vpn-cancel', status: 'done' });
});

// ---- link.js: reconnect hello, setVpnAsks and the ctl2 gate ----
const EventEmitter = require('events');
const C = require('../src/link-core.js');
const { Link } = require('../src/link.js');

function fakeLink(caps) {
  const pub = 'a'.repeat(64);
  const l = Object.create(Link.prototype);
  EventEmitter.call(l);
  const dev = { pub, name: 'Phone', kind: 'controller', own: false, ctl: true };
  Object.assign(l, { devices: [dev], secrets: { [pub]: 'ee'.repeat(32) }, peers: new Map(), sessOut: new Map(), sessOpens: new Map(), ctlConns: new Map(), ctlSeq: 0,
    now: () => 1000, ctlHq: 'idle', name: 'Desk', limiter: new C.RateLimiter({ now: () => 1000 }), queryLimiter: new C.RateLimiter({ burst: 16, everyMs: 2000, now: () => 1000 }),
    snap: { projects: [], workers: [], delivered: 0 } });
  l.sealed = () => l.devices;
  const sent = [];
  l.write = (conn, m) => sent.push(m);
  l.emit = EventEmitter.prototype.emit.bind(l);
  l.on = EventEmitter.prototype.on.bind(l);
  l.listenerCount = EventEmitter.prototype.listenerCount.bind(l);
  l.flushCtlAsks = () => {};
  const conn = { destroyed: false, destroy() { this.destroyed = true; } };
  l.ctlConns.set(pub, { conn, sentJson: '', statuses: new Map() });
  return { l, dev, conn, sent, hello: () => l.handleCtl(conn, dev, { t: 'hello', v: 2, caps }) };
}

const REQ = (id) => ({ id, profile: 'Corp', kind: 'code', expiresAt: 99 });

test('a reconnect hello sends ctl-vpn-state to a ctl2 phone, also when the list is empty', () => {
  const a = fakeLink(['ctl', 'sess', 'ctl2']);
  a.hello();
  assert.deepEqual(a.sent.filter((m) => m.t === 'ctl-vpn-state').map((m) => m.reqs), [[]]);
  const b = fakeLink(['ctl', 'sess', 'ctl2']);
  b.l.setVpnAsks([REQ('r1')]);
  b.sent.length = 0;
  b.hello();
  assert.deepEqual(b.sent.find((m) => m.t === 'ctl-vpn-state').reqs, [REQ('r1')]);
  const old = fakeLink(['ctl', 'sess']);
  old.hello();
  assert.ok(!old.sent.some((m) => m.t === 'ctl-vpn-state'));
});

test('setVpnAsks pushes only on change (dedup)', () => {
  const { l, sent } = fakeLink(['ctl', 'sess', 'ctl2']);
  l.handleCtl(l.ctlConns.values().next().value.conn, l.devices[0], { t: 'hello', v: 2, caps: ['ctl', 'sess', 'ctl2'] });
  const n = () => sent.filter((m) => m.t === 'ctl-vpn-state').length;
  const base = n();
  l.setVpnAsks([]);
  assert.equal(n(), base);                  // empty to empty: nothing
  l.setVpnAsks([REQ('r1')]);
  assert.equal(n(), base + 1);
  l.setVpnAsks([REQ('r1')]);
  assert.equal(n(), base + 1);              // same list: nothing
  l.setVpnAsks([]);
  assert.equal(n(), base + 2);
});

test('setVpnAsks drops only the bad entries and caps at 8 after filtering', () => {
  const { l } = fakeLink(['ctl', 'sess', 'ctl2']);
  l.setVpnAsks([{ id: 'bad id', profile: 'x', kind: 'code', expiresAt: 1 }, REQ('r1'), { id: 'r2', profile: 'x', kind: 'other', expiresAt: 1 }, null, REQ('r3')]);
  assert.deepEqual(l.vpnAsks.map((r) => r.id), ['r1', 'r3']);
  l.setVpnAsks([{ id: 'bad id' }, ...Array.from({ length: 12 }, (_, i) => REQ(`q${i}`))]);
  assert.equal(l.vpnAsks.length, 8);
  assert.equal(l.vpnAsks[0].id, 'q0');
});

test('a non-ctl2 phone cannot send ctl-vpn-code or ctl-vpn-cancel', () => {
  const old = fakeLink(['ctl', 'sess']);
  old.hello();
  const seen = [];
  old.l.on('ctl-vpn-code', (o) => seen.push(o));
  old.l.on('ctl-vpn-cancel', (o) => seen.push(o));
  old.l.handleCtl(old.conn, old.dev, { t: 'ctl-vpn-code', id: 'a1', req: 'r1', code: CODE });
  old.l.handleCtl(old.conn, old.dev, { t: 'ctl-vpn-cancel', id: 'a2', req: 'r1' });
  assert.equal(seen.length, 0);
  assert.ok(!old.sent.some((m) => m.t === 'ctl-ack'));
  const ok2 = fakeLink(['ctl', 'sess', 'ctl2']);
  ok2.hello();
  const got = [];
  ok2.l.on('ctl-vpn-code', (o) => got.push(o));
  ok2.l.handleCtl(ok2.conn, ok2.dev, { t: 'ctl-vpn-code', id: 'a1', req: 'r1', code: CODE });
  assert.equal(got.length, 1);
});
