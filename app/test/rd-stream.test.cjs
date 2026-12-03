'use strict';
// Media stream on a local HyperDHT testnet: single-use endpoint, token proof, only the controller key.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { FRAME } = require('../src/rd-core.js');

test('host stream: right key + token works once; wrong key and replayed token are refused', { timeout: 60000 }, async (t) => {
  let DHT, createTestnet, S;
  try { DHT = require('hyperdht'); createTestnet = require('hyperdht/testnet'); S = require('../src/rd-stream.js'); } catch { return t.skip('hyperdht not available'); }
  const net = await createTestnet(3); t.after(() => net.destroy());
  const mk = () => new DHT({ bootstrap: net.bootstrap });
  const hostDht = mk(), good = mk(), bad = mk(); t.after(async () => { await Promise.all([hostDht, good, bad].map((d) => d.destroy())); });
  const goodKp = DHT.keyPair(crypto.randomBytes(32)), badKp = DHT.keyPair(crypto.randomBytes(32));
  const got = [];
  const h = await S.hostStream({ dht: hostDht, controllerPub: goodKp.publicKey.toString('hex'), onSession: (s) => { s.onFrame((f) => got.push(f)); s.send(FRAME.CLIP, 'hi'); } });
  t.after(() => h.close());
  await assert.rejects(S.connectStream({ dht: bad, keyPair: badKp, server: h.server, token: h.token }));   // not the controller key
  const c = await S.connectStream({ dht: good, keyPair: goodKp, server: h.server, token: h.token });
  const back = []; c.onFrame((f) => back.push(f));
  c.send(FRAME.INPUT, Buffer.from([1, 0, 1, 0, 2]));
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(got.length, 1); assert.equal(back[0].payload.toString(), 'hi');
  c.close();
  await new Promise((r) => setTimeout(r, 500));
  await assert.rejects(S.connectStream({ dht: good, keyPair: goodKp, server: h.server, token: h.token }));   // single use
});
