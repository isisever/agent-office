'use strict';
// A handoff offer must reach the receiver's view, or both sides must learn that it did not. No network.
const test = require('node:test');
const assert = require('node:assert');
const { Link } = require('../src/link.js');

const P = Link.prototype;
const base = (caps) => ({ handoffsOut: new Map(), handoffAckMs: 20, sent: [], write(conn, m) { this.sent.push([conn, m]); }, peerHas: (_p, c) => caps.includes(c), sendOffer: P.sendOffer });

test('a lost offer ends as not-delivered and is re-sent on a new connection', async () => {
  const link = base(['ho-ack']);
  let result = null;
  const h = { pub: 'p', stage: 'asking', offerMsg: { t: 'ho-offer' }, finish: (r) => { result = r; } };
  link.handoffsOut.set('1', h);
  link.sendOffer(h, 'old');
  P.resendOffers.call(link, 'p', 'new');
  assert.deepStrictEqual(link.sent.map((x) => x[0]), ['old', 'new']);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepStrictEqual(result, { ok: false, reason: 'not-delivered' });
});

test('a peer without ho-ack is not timed out early', async () => {
  const link = base([]);
  let result = null;
  link.sendOffer({ pub: 'p', offerMsg: {}, finish: (r) => { result = r; } }, 'c');
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(result, null);
});
