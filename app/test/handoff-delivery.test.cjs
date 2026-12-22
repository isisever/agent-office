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

test('handoff card buttons are visible without hover', () => {
  const read = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', f), 'utf8');
  const js = read('devices.js');
  const cards = js.slice(js.indexOf('// v3.29 handoffs: offers'), js.indexOf('const p = view.pairing;'));
  assert.ok(cards.includes("class: 'sb-ho-btn'"));
  assert.ok(!cards.includes("class: 'sb-x'"));
  const rule = /\.sb-ho-btn \{[^}]*\}/.exec(read('style.css'));
  assert.ok(rule && !/opacity|display:\s*none|visibility/.test(rule[0]));
});

const PUB = 'a'.repeat(64);
const ID = '0123456789abcdef';
const receiver = () => Object.assign(Object.create(P), {
  devices: [{ pub: PUB, name: 'peer', own: true, allowHandoff: true }], secrets: { [PUB]: 'b'.repeat(64) },
  handoffsIn: new Map(), handoffsOut: new Map(), handoffAskMs: 20, sent: [], events: [], now: () => Date.now(),
  write(conn, m) { this.sent.push([conn, m]); }, peerHas: () => true, emit(name) { this.events.push(name); }, discardSinks() {},
});

test('a re-sent offer keeps one card, and its ask timeout answers on the new connection', async () => {
  const link = receiver();
  link.receiveOffer('old', { pub: PUB }, { id: ID });
  link.receiveOffer('new', { pub: PUB }, { id: ID });
  assert.strictEqual(link.handoffsIn.size, 1);
  assert.strictEqual(link.events.filter((e) => e === 'handoff-offer').length, 1);
  assert.deepStrictEqual(link.sent.map(([c, m]) => [c, m.t]), [['old', 'ho-ack'], ['new', 'ho-ack']]);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepStrictEqual(link.sent.at(-1), ['new', { t: 'ho-answer', id: ID, ok: false, reason: 'timeout' }]);
});

test('an invalid offer is declined with bad-data', () => {
  const link = receiver();
  link.handle('c', { pub: PUB }, { t: 'ho-offer', id: ID });
  assert.deepStrictEqual(link.sent, [['c', { t: 'ho-answer', id: ID, ok: false, reason: 'bad-data' }]]);
});

test('ho-ack clears the ack timer', async () => {
  const link = receiver();
  let result = null;
  const h = { pub: PUB, finish: (r) => { result = r; } };
  h.ackTimer = setTimeout(() => h.finish({ ok: false }), 20);
  link.handoffsOut.set(ID, h);
  link.handle('c', { pub: PUB }, { t: 'ho-ack', id: ID });
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(result, null);
});

test('a peer without ho-ack gets no re-send: the offer ends as offline on the new connection', () => {
  const link = base([]);
  let result = null;
  const h = { pub: 'p', stage: 'asking', conn: 'old', offerMsg: {}, finish: (r) => { result = r; } };
  link.handoffsOut.set('1', h);
  P.resendOffers.call(link, 'p', 'new');
  assert.deepStrictEqual(result, { ok: false, reason: 'offline' });
  assert.strictEqual(h.conn, 'new');
  assert.strictEqual(link.sent.length, 0);
});
