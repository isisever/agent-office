'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createCtlQueue } = require('../src/ctl-queue.js');
const { createPhoneGate, tabBusy } = require('../src/phone-gate.js');
const V = require('../src/voice-say.js');

// The attempt of main.js ctlSendNow, reduced: wait while the tab is busy or the last phone message's turn is not over.
function rig() {
  const s = { busy: true, typed: [], clock: 0 };
  const gate = createPhoneGate({ now: () => s.clock, graceMs: 8000 });
  const q = createCtlQueue({ now: () => s.clock, ttlMs: 60 * 60 * 1000,
    attempt: (key, text) => { if (!gate.ready(key, s.busy)) return 'wait'; s.typed.push(text); gate.typed(key); return 'ok'; } });
  return { s, q, gate };
}

test('a phone message sent while the tab is busy is held, then typed after idle', () => {
  const { s, q } = rig();
  assert.equal(q.submit('p', 'hello'), 'queued');
  q.drain();
  assert.deepEqual(s.typed, []);
  s.busy = false;
  assert.equal(q.drain(), 1);
  assert.deepEqual(s.typed, ['hello']);
});

test('two queued messages each get their own turn: the second waits for the first turn to end', () => {
  const { s, q } = rig();
  q.submit('p', 'one'); q.submit('p', 'two');
  s.busy = false;
  assert.equal(q.drain(), 1);            // only the first
  assert.deepEqual(s.typed, ['one']);
  assert.equal(q.drain(), 0);            // its turn has not shown yet: not idle, only not started
  s.busy = true;  assert.equal(q.drain(), 0);   // its turn runs
  s.busy = false; assert.equal(q.drain(), 1);   // over: the second is typed
  assert.deepEqual(s.typed, ['one', 'two']);
});

test('a turn too short to show busy releases the gate after the grace period', () => {
  const { s, q } = rig();
  s.busy = false;
  q.submit('p', 'one'); q.submit('p', 'two');
  assert.deepEqual(s.typed, ['one']);
  s.clock = 9000;
  q.drain();
  assert.deepEqual(s.typed, ['one', 'two']);
});

test('a stale pending voice turn is settled with an error on idle, so a later reply lands on the right turn', () => {
  const q = V.createTurnQueue();
  q.push('c', true, () => {});          // absorbed into another turn: never gets a result
  q.push('c', true, () => {});          // the later one does
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 5000;
    const flushed = q.noteMessage('c', { type: 'system', subtype: 'session_state_changed', state: 'idle' });
    assert.ok(flushed);
    assert.equal(flushed.payload.error, true);
    assert.equal(flushed.before.payload.error, true);   // both orphans, oldest first
    assert.equal(q.pending('c'), 0);
    assert.equal(q.settle('c', { result: '<say>Late.</say>' }), null);   // a stray result settles nothing
  } finally { Date.now = realNow; }
});

test('a turn typed a moment ago is not an orphan of the idle that arrives with it', () => {
  const q = V.createTurnQueue();
  q.push('c', true, () => {});
  assert.equal(q.noteMessage('c', { type: 'system', subtype: 'session_state_changed', state: 'idle' }), null);
  assert.equal(q.pending('c'), 1);
});

test('link: an ack and a spoken reply reach the phone after a reconnect (addressed by device, buffered while offline)', () => {
  const mod = require('../src/link.js');
  const Cls = Object.values(mod).find((v) => typeof v === 'function' && v.prototype && typeof v.prototype.toDevice === 'function');
  assert.ok(Cls, 'class with toDevice');
  const written = [];
  const fakeThis = { devOut: new Map(), ctlConns: new Map(), peers: new Map(), now: () => 1000, write: (c, m) => written.push([c.id, m]) };
  Cls.prototype.toDevice.call(fakeThis, 'pub', { t: 'ctl-ack', id: 'a' });   // offline: buffered
  assert.equal(written.length, 0);
  fakeThis.ctlConns.set('pub', { conn: { id: 'new', destroyed: false } }); fakeThis.peers.set('pub', {});
  Cls.prototype.flushDevOut.call(fakeThis, 'pub');
  assert.deepEqual(written, [['new', { t: 'ctl-ack', id: 'a' }]]);
  Cls.prototype.toDevice.call(fakeThis, 'pub', { t: 'ctl-voice' });   // online: straight to the current connection
  assert.equal(written.length, 2);
});

test('tabBusy: a terminal tab is busy only mid-turn or with a draft; non-Claude tabs and background agents are not', () => {
  assert.equal(tabBusy({ gui: false, why: 'turn' }), true);
  assert.equal(tabBusy({ gui: false, why: 'draft' }), true);
  assert.equal(tabBusy({ gui: false, why: 'session' }), false);   // shell/non-Claude/no pid file: chatSend refuses at once
  assert.equal(tabBusy({ gui: false, why: 'agents' }), false);    // the CLI accepts input while agents run
  assert.equal(tabBusy({ gui: false, why: '' }), false);
  assert.equal(tabBusy({ gui: true, liveBusy: true }), true);
  assert.equal(tabBusy({ gui: true, liveBusy: false, why: 'turn' }), false);
});
