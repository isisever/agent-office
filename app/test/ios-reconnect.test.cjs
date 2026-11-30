// The paired phone's reconnect recovery (ios/core/ctl-client.js): rebuild ladder, 3 s refresh, timers stop when connected.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CtlClient } = require('../../ios/core/ctl-client.js');

function fakeSwarmClass(made) {
  return class FakeSwarm {
    constructor() { this.joins = 0; this.refreshes = 0; this.destroyed = false; this.dht = { online: true }; made.push(this); }
    on() {}
    join() { this.joins++; return { refresh: () => { this.refreshes++; return Promise.resolve(); } }; }
    async destroy() { this.destroyed = true; }
    async resume() { this.resumed = true; }
  };
}
function make(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const made = [];
  const events = [];
  const crypto = require('node:crypto');
  const c = new CtlClient({ Hyperswarm: fakeSwarmClass(made), crypto,
    keyPair: { publicKey: Buffer.alloc(32, 1), secretKey: Buffer.alloc(64, 2) }, paired: { pub: 'aa'.repeat(32), secret: 'bb'.repeat(32), name: 'Mac' }, onEvent: (e) => events.push(e) });
  return { c, made, events };
}

test('rebuild ladder is 4s, 10s, 20s, 40s, then every 60s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((i) => CtlClient.rebuildDelay(i)), [4000, 10000, 20000, 40000, 60000, 60000, 60000]);
});

test('paired connect refreshes every 3s and rebuilds the swarm on the ladder', (t) => {
  const { c, made } = make(t);
  c.connect();
  assert.equal(made.length, 1);
  t.mock.timers.tick(3000);
  assert.equal(made[0].refreshes, 1);
  t.mock.timers.tick(1000);   // 4 s: first rebuild
  assert.equal(made.length, 2);
  assert.ok(made[0].destroyed);
  t.mock.timers.tick(10000);  // +10 s: second
  assert.equal(made.length, 3);
  for (const ms of [20000, 40000, 60000]) t.mock.timers.tick(ms);
  assert.equal(made.length, 6);
  assert.ok(made[5].joins >= 1);
  assert.equal(c.diag().attempts > 0, true);
  assert.equal(c.diag().dht, 'online');
  c.stopRecovery();
});

test('timers stop once connected and restart on disconnect; resume rebuilds at once', (t) => {
  const { c, made } = make(t);
  c.connect();
  const conn = { destroyed: false, write() {}, destroy() { this.destroyed = true; }, on(ev, fn) { (this.h ||= {})[ev] = fn; } };
  c.session(conn);
  assert.equal(c.rec, null);
  t.mock.timers.tick(200000);
  assert.equal(made.length, 1);   // no rebuild while connected
  conn.h.close();
  assert.ok(c.rec);
  t.mock.timers.tick(4000);
  assert.equal(made.length, 2);
  c.stopRecovery();
  return c.resume().then(() => { assert.equal(made.length, 3); assert.ok(c.rec); c.stopRecovery(); });
});

test('desktop re-announces offline controller topics periodically', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { Link } = require('../src/link.js');
  const C = require('../src/link-core.js');
  const pub = 'cc'.repeat(32);
  const l = Object.create(Link.prototype);
  const refreshed = [];
  Object.assign(l, { destroyed: false, ctlConns: new Map(), devices: [{ pub, name: 'Phone', kind: 'controller', ctl: true }], secrets: { [pub]: 'ee'.repeat(32) },
    swarm: { join: () => ({ refresh: () => { refreshed.push(1); return Promise.resolve(); } }) } });
  l.startOfflineRefresh(60000);
  t.mock.timers.tick(60000);
  assert.equal(refreshed.length, 1);
  l.ctlConns.set(pub, {});   // connected: no refresh needed
  t.mock.timers.tick(60000);
  assert.equal(refreshed.length, 1);
  clearInterval(l.offlineTimer);
  assert.ok(C);
});
