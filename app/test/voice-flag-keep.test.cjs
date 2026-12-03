// A phone's voice flag on ctl-send survives a flapping link (no peers entry, no 'voice' cap on record) and the ctl-queue restore.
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



test('ctl-send voice:true reaches the ctl-op even when the caps on record lack voice', () => {
  {
    const x = fakeLink(['ctl', 'sess', 'ctl2']);   // the hello on record lists no 'voice' (older phone build or a stale entry)
    let op = null;
    x.l.on('ctl-op', (o) => { op = o; o.reply('queued'); });
    x.l.handleCtl(x.conn, x.dev, { t: 'ctl-send', id: 'v1', project: 'p1', text: 'hello', voice: true });
    assert.equal(op.voice, true);
    assert.equal(typeof op.voiceSay, 'function');
    op.voiceSay({ say: 'Hi.', text: 'Hi there.' });
    assert.deepEqual(x.sent.at(-1), { t: 'ctl-voice', project: 'p1', say: 'Hi.', text: 'Hi there.' });
    x.l.handleCtl(x.conn, x.dev, { t: 'ctl-send', id: 'v2', project: 'p1', text: 'plain' });
    assert.equal(op.voice, undefined);   // a plain send stays plain
  }
});

test('ctl-queue keeps the voice flag across snapshot, serialize, load and restore', () => {
  const Q = require('../src/ctl-queue.js');
  const got = [];
  const mk = () => Q.createCtlQueue({ now: () => 1000, ttlMs: 100000, max: 5, attempt: (k, t, meta) => { if (got.length === 0 && mk.busy) return 'wait'; got.push([t, meta]); return 'ok'; } });
  mk.busy = true;
  const q1 = mk();
  q1.submit('p1', 'spoken', { voice: true, voiceSay: () => {} });
  q1.submit('p1', 'typed', { fresh: true });
  q1.submit('p1', 'plain', {});
  const snap = q1.snapshot();
  assert.deepEqual(snap.map((e) => [e.text, e.voice === true, e.fresh === true]), [['spoken', true, false], ['typed', false, true], ['plain', false, false]]);
  const loaded = Q.loadQueue(Q.serializeQueue(snap), 1000);
  assert.deepEqual(loaded.map((e) => [e.text, e.voice === true, e.fresh === true]), [['spoken', true, false], ['typed', false, true], ['plain', false, false]]);
  const q2 = mk();
  q2.restore(loaded);
  mk.busy = false;
  q2.drain();
  assert.equal(got.find((g) => g[0] === 'spoken')[1].voice, true);
  assert.equal(got.find((g) => g[0] === 'typed')[1].fresh, true);
});
