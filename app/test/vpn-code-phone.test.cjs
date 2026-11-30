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
