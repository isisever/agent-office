// v3.181 ctl-board: wire validator, the desktop's row builder, cap gating and the shared query limiter.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const C = require('../src/link-core.js');
const W = require('../src/link-wire.js');
const BM = require('../src/board-model.js');
const { Link } = require('../src/link.js');

test('ctl-board wire: request defaults, caps and cleaned rows', () => {
  assert.ok(W.CTL_CAPS.includes('ctl3'));
  assert.deepEqual(W.validateCtl({ t: 'ctl-board', id: 'b1' }), { t: 'ctl-board', id: 'b1', limit: 20 });
  assert.equal(W.validateCtl({ t: 'ctl-board', id: 'b1', limit: 5 }).limit, 5);
  assert.equal(W.validateCtl({ t: 'ctl-board', id: 'bad id' }), null);
  assert.equal(W.validateCtl({ t: 'ctl-board', id: 'b', items: Array.from({ length: 21 }, () => ({})) }), null);
  const r = W.validateCtl({ t: 'ctl-board', id: 'b', items: [
    { task: '7', title: 'x'.repeat(500), project: 'p', state: 'lost', reason: 'resend', actions: ['retry', 'retry', 'rm -rf', 'dismiss'], at: 5, path: '/etc/passwd' },
    { task: '8', title: 't', project: 'p', state: 'nope', at: 5 },
    { task: 'bad id', title: 't', state: 'lost', at: 5 },
  ] });
  assert.equal(r.items.length, 1);
  assert.deepEqual(Object.keys(r.items[0]).sort(), ['actions', 'at', 'project', 'reason', 'state', 'task', 'title']);
  assert.ok(r.items[0].title.length <= 120);
  assert.deepEqual(r.items[0].actions, ['retry', 'dismiss']);
});

test('needsYouRows lists only tasks waiting on the person, newest first, capped, without text beyond titles', () => {
  const tasks = [
    { id: '1', status: 'running', title: 'busy', project: 'a' },
    { id: '2', status: 'failed', title: 'old', project: 'a', finishedAt: 100, report: true, dir: '/Users/x/secret' },
    { id: '3', status: 'lost', title: 'new', project: 'b', finishedAt: 200 },
    { id: '4', status: 'reported', title: 'done', project: 'b' },
    { id: '5', status: 'rejected', reason: 'cancelled', title: 'cancelled', project: 'b' },
    { id: '6', status: 'blocked', title: 'line\nbreak', project: 'c', finishedAt: 50 },
  ];
  const rows = BM.needsYouRows({ tasks }, 20, 999);
  assert.deepEqual(rows.map((r) => r.task), ['3', '2', '6']);
  assert.deepEqual(rows[0], { task: '3', title: 'new', project: 'b', state: 'lost', reason: '', actions: ['retry', 'dismiss'], at: 200 });
  assert.equal(rows[2].title, 'line break');
  assert.equal(JSON.stringify(rows).includes('secret'), false);
  assert.equal(BM.needsYouRows({ tasks }, 2).length, 2);
  assert.equal(BM.needsYouRows({ tasks: Array.from({ length: 50 }, (_, i) => ({ id: `x${i}`, status: 'lost', title: 't' })) }, 99).length, 20);
  assert.deepEqual(BM.needsYouRows(null), []);
  for (const r of rows) assert.ok(W.validateCtl({ t: 'ctl-board', id: 'b', items: [r] }).items.length === 1);
});

function mkLink(caps) {
  const pub = 'cc'.repeat(32);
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
  const conn = { destroyed: false, destroy() { this.destroyed = true; } };
  l.handleCtl(conn, dev, { t: 'hello', v: 2, caps });
  sent.length = 0;
  return { l, conn, dev, sent };
}

test('link: ctl-board needs the phone to say ctl3; replies come from the host handler; the shared query limiter applies', () => {
  const old = mkLink(['ctl', 'sess', 'ctl2']);
  old.l.on('ctl-board', () => assert.fail('an older phone must not reach the handler'));
  old.l.handleCtl(old.conn, old.dev, { t: 'ctl-board', id: 'b0' });
  assert.equal(old.sent.filter((m) => m.t === 'ctl-board').length, 0);

  const { l, conn, dev, sent } = mkLink(['ctl', 'sess', 'ctl2', 'ctl3']);
  const row = { task: '3', title: 'new', project: 'b', state: 'lost', reason: '', actions: ['retry', 'dismiss'], at: 200 };
  l.handleCtl(conn, dev, { t: 'ctl-board', id: 'b1' });   // no handler: empty answer
  assert.deepEqual(sent.pop(), { t: 'ctl-board', id: 'b1', items: [] });
  l.on('ctl-board', ({ reply }) => reply(Array.from({ length: 30 }, () => row)));
  l.handleCtl(conn, dev, { t: 'ctl-board', id: 'b2', limit: 3 });
  assert.equal(sent.pop().items.length, 3);
  // 16 burst shared with ctl-reports: 2 are used, 14 more pass, then answers are empty
  for (let i = 0; i < 14; i++) l.handleCtl(conn, dev, { t: 'ctl-board', id: `c${i}` });
  assert.equal(sent.pop().items.length > 0, true);
  l.handleCtl(conn, dev, { t: 'ctl-board', id: 'late' });
  assert.deepEqual(sent.pop(), { t: 'ctl-board', id: 'late', items: [], limited: true });
});

test('iOS controller gates ctl-board on ctl3, main.js wires the handler, the phone sends the request', () => {
  const root = path.join(__dirname, '..', '..');
  const ctl = fs.readFileSync(path.join(root, 'ios', 'core', 'controller.js'), 'utf8');
  assert.match(ctl, /msg\.t === 'ctl-board'[^]*caps\?\.includes\('ctl3'\)/);
  assert.match(ctl, /SENDABLE = new Set\(\[[^\]]*'ctl-board'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), /ctlBoard: \(limit\) => BM\.needsYouRows\(loadHqBoard\(\), limit\)/);
  const sw = fs.readFileSync(path.join(root, 'ios', 'AgentOfficeRemote', 'WorkletModel.swift'), 'utf8');
  assert.match(sw, /"t": "ctl-board"/);
  assert.match(fs.readFileSync(path.join(root, 'ios', 'AgentOfficeRemote', 'ContentView.swift'), 'utf8'), /link\.requestBoard\(\)/);
});
