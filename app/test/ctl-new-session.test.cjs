// Cap 'new-session': a phone opens a new empty session tab in one project (the desktop "+"), no prompt.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const C = require('../src/link-core.js');
const W = require('../src/link-wire.js');
const { Link } = require('../src/link.js');

function fakeLink(caps) {
  const pub = 'cc'.repeat(32);
  const l = Object.create(Link.prototype);
  EventEmitter.call(l);
  const dev = { pub, name: 'Phone', kind: 'controller', own: false, ctl: true };
  Object.assign(l, { devices: [dev], secrets: { [pub]: 'ee'.repeat(32) }, peers: new Map(), sessOut: new Map(), sessOpens: new Map(), ctlConns: new Map(), ctlSeq: 0,
    now: () => 1000, ctlHq: 'idle', name: 'Desk', limiter: new C.RateLimiter({ now: () => 1000 }), queryLimiter: new C.RateLimiter({ burst: 16, everyMs: 2000, now: () => 1000 }),
    snap: { projects: [{ id: 'p1', name: 'Alpha', engine: 'claude', status: 'working', working: 1, attention: null }, { id: 'p2', name: 'Beta', engine: 'agy', status: 'idle', working: 0, attention: null }], workers: [], delivered: 0 } });
  l.sealed = () => l.devices;
  const sent = [];
  l.write = (conn, m) => sent.push(m);
  l.emit = EventEmitter.prototype.emit.bind(l);
  l.on = EventEmitter.prototype.on.bind(l);
  l.listenerCount = EventEmitter.prototype.listenerCount.bind(l);
  const conn = { destroyed: false, destroy() { this.destroyed = true; } };
  l.handleCtl(conn, dev, { t: 'hello', v: 2, caps });
  return { l, dev, conn, sent };
}


test('wire: cap, frame validation and ack op', () => {
  assert.ok(W.CTL_CAPS.includes('new-session'));
  assert.deepEqual(W.validateCtl({ t: 'ctl-new-session', id: 'a', project: 'p1', x: 1 }), { t: 'ctl-new-session', id: 'a', project: 'p1' });
  assert.equal(W.validateCtl({ t: 'ctl-new-session', id: 'a' }), null);
  assert.equal(W.validateCtl({ t: 'ctl-new-session', id: 'bad id', project: 'p1' }), null);
  assert.equal(W.validateCtl({ t: 'ctl-ack', id: 'a', op: 'new-session', status: 'done' }).op, 'new-session');
});

test('the host gets op new-session and the ack follows its reply; refusals carry a reason', () => {
  const x = fakeLink(['ctl', 'sess', 'ctl2', 'new-session']);
  const seen = [];
  x.l.on('ctl-op', (o) => { seen.push([o.op, o.project, o.text]); o.reply(o.project === 'p1' ? 'ok' : 'engine'); });
  const go = (m) => { x.l.handleCtl(x.conn, x.dev, m); return x.sent.at(-1); };
  assert.deepEqual(go({ t: 'ctl-new-session', id: 'n1', project: 'p1' }), { t: 'ctl-ack', id: 'n1', op: 'new-session', status: 'done' });
  assert.deepEqual(seen.at(-1), ['new-session', 'p1', undefined]);
  assert.equal(go({ t: 'ctl-new-session', id: 'n2', project: 'p2' }).reason, 'engine');
  assert.equal(go({ t: 'ctl-new-session', id: 'n3', project: 'p1:2' }).reason, 'unknown-project');
  x.l.removeAllListeners('ctl-op');
  assert.equal(go({ t: 'ctl-new-session', id: 'n4', project: 'p1' }).reason, 'failed');
});

test('ignored without ctl2 or without the new-session cap', () => {
  for (const caps of [['ctl', 'sess', 'new-session'], ['ctl', 'sess', 'ctl2']]) {
    const x = fakeLink(caps);
    let called = false;
    x.l.on('ctl-op', () => { called = true; });
    x.l.handleCtl(x.conn, x.dev, { t: 'ctl-new-session', id: 'n1', project: 'p1' });
    assert.ok(!called);
    assert.ok(!x.sent.some((m) => m.t === 'ctl-ack'));
  }
});

test('rate limited like the neighbouring ops', () => {
  const x = fakeLink(['ctl', 'sess', 'ctl2', 'new-session']);
  x.l.on('ctl-op', (o) => o.reply('ok'));
  let last;
  for (let i = 0; i < 20; i++) { x.l.handleCtl(x.conn, x.dev, { t: 'ctl-new-session', id: `n${i}`, project: 'p1' }); last = x.sent.at(-1); }
  assert.equal(last.reason, 'rate-limited');
});

test('the phone controller allowlists new-session (ctl2 only)', () => {
  const K = require('../../ios/core/controller.js');
  assert.ok(K.SENDABLE.has('ctl-new-session'));
  assert.ok(K.CTL2_ONLY.has('ctl-new-session'));
});

test('abuse gate: at most 8 open tabs per project and one new session per device per 3 s', () => {
  const { newSessionGate } = require('../src/ctl-ops.js');
  const last = new Map();
  assert.equal(newSessionGate(7, 'devA', 1000, last), 'ok');
  assert.equal(newSessionGate(7, 'devA', 3999, last), 'rate-limited');
  assert.equal(newSessionGate(7, 'devB', 3999, last), 'ok');   // per device
  assert.equal(newSessionGate(7, 'devA', 4000, last), 'ok');
  assert.equal(newSessionGate(8, 'devC', 9000, last), 'open-cap');
  assert.equal(last.has('devC'), false, 'a refused request does not start the cooldown');
  assert.ok(W.CTL_ACK_REASONS.includes('open-cap') && W.CTL_ACK_REASONS.includes('rate-limited'));
});

test('ctlNewSession keeps its early-return guards and the gate (source check, main.js needs Electron)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  const body = src.slice(src.indexOf('function ctlNewSession('), src.indexOf('/** A phone\'s stop-task / stop-all'));
  assert.match(body, /!r \|\| r\.tab \|\| r\.project\.hq \|\| r\.project\.staffOwner \|\| String\(id\) === HQ\.HQ_ID\) return 'unknown-project'/);
  assert.match(body, /P\.engineOf\(r\.project\) !== 'claude'\) return 'engine'/);
  assert.match(body, /CTLO\.newSessionGate\(1 \+ P\.tabsOf\(r\.project\)\.length, device, Date\.now\(\), newSessionLast\)/);
  assert.ok(body.indexOf('newSessionGate') < body.indexOf('openTab('), 'the gate runs before the tab is opened');
});
