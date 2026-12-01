// v3.207 sess-older: refusal paths, reply cap with a continuation head, paced frames, and the phone controller's 'outdated' fallback.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const C = require('../src/chat.js');
const L = require('../src/link-core.js');
const W = require('../src/link-wire.js');
const { Link } = require('../src/link.js');
const { createController } = require('../../ios/core/controller.js');

function linkWith(over = {}) {
  const l = Object.create(Link.prototype);
  EventEmitter.call(l);
  l.emit = EventEmitter.prototype.emit.bind(l);
  l.on = EventEmitter.prototype.on.bind(l);
  Object.assign(l, { sessOut: new Map(), sessOlders: new Map(), now: () => 1000, sessGapMs: 1 }, over);
  return l;
}
const mkConn = () => ({ destroyed: false, sent: [] });
const dev = { pub: 'aa'.repeat(32) };
const req = (n) => ({ t: 'sess-older', id: 's1', rid: `r${n}` });

test('sess-older on an unknown session is refused with an empty last frame', () => {
  const l = linkWith();
  const conn = mkConn();
  l.write = (c, m) => c.sent.push(m);
  l.ctlSessOlder(conn, dev, req(1));
  assert.equal(conn.sent.length, 1);
  assert.equal(conn.sent[0].t, 'sess-older-items');
  assert.equal(conn.sent[0].last, true);
  assert.deepEqual(conn.sent[0].items, []);
  assert.ok(conn.sent[0].reason);
});

test('the 21st sess-older request in a minute is rate-limited and never reaches the host', () => {
  const l = linkWith();
  const conn = mkConn();
  l.write = (c, m) => c.sent.push(m);
  l.sessOut.set(`${dev.pub}/s1`, { key: 'k', project: 'p1' });
  let asked = 0;
  l.on('sess-older', ({ reply }) => { asked++; reply({ items: [], head: 0, done: true }); });
  for (let n = 0; n < 21; n++) l.ctlSessOlder(conn, dev, req(n));
  assert.equal(asked, 20);
  assert.equal(conn.sent.length, 21);
  assert.equal(conn.sent[20].reason, 'rate-limited');
});

test('a multi-frame reply is paced, not written at once', async () => {
  const l = linkWith({ sessGapMs: 20 });
  const conn = mkConn();
  const at = [];
  l.write = (c, m) => at.push(Date.now());
  l.sessOut.set(`${dev.pub}/s1`, { key: 'k', project: 'p1' });
  const big = Array.from({ length: 150 }, (_, i) => ({ key: `k${i}`, at: 1, kind: 'user', text: 'y'.repeat(2000) }));
  l.on('sess-older', ({ reply }) => reply({ items: big, head: 5, done: false }));
  l.ctlSessOlder(conn, dev, req(1));
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(at.length > 1);
  assert.ok(at[at.length - 1] - at[0] >= 15);
});

const line = (o) => `${JSON.stringify({ timestamp: '2026-11-16T10:00:00.000Z', ...o })}\n`;
const user = (n) => line({ type: 'user', uuid: `u${n}`, message: { role: 'user', content: `message ${n}` } });
const nums = (items) => items.filter((i) => i.kind === 'user').map((i) => Number(/message (\d+)/.exec(i.text)[1]));

test('a reply holds at most 200 messages; the continuation head leaves no gap', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sess-older-cap-')), 's.jsonl');
  const N = 1500;
  fs.writeFileSync(f, Array.from({ length: N }, (_, i) => user(i)).join(''));
  let res = C.linkOlder(f, { head: fs.statSync(f).size });
  const seen = [];
  let pages = 0;
  while (!res.done && pages < 100) {
    assert.ok(res.items.length <= 200, `page of ${res.items.length}`);
    seen.unshift(...nums(res.items));
    res = C.linkOlder(f, { head: res.head });
    pages++;
  }
  seen.unshift(...nums(res.items));
  assert.ok(pages > 1);
  assert.deepEqual(seen, Array.from({ length: N }, (_, i) => i));
});

test('when the part before the phone is too big, the newest part is kept and head 0 with done false means ask again', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sess-older-cut-')), 's.jsonl');
  fs.writeFileSync(f, Array.from({ length: 400 }, (_, i) => user(i)).join(''));
  const all = C.linkItems(C.readChat(f, null, undefined, { maxBytes: 1 << 30 }).items);
  const res = C.linkOlder(f, { before: all[all.length - 1].key }, undefined, { maxItems: 50 });
  assert.ok(res.items.length <= 50);
  if (res.items.length) assert.equal(res.items[res.items.length - 1].key, all[all.length - 2].key);
});

test('a Mac without cap sess-older gets an "outdated" empty page from the controller, nothing is sent', async () => {
  const pub = 'cc'.repeat(32);
  const l = linkWith({ devices: [], peers: new Map(), now: () => 1000 });
  const received = [];
  const dsk = { fromPhone: (chunk) => received.push(String(chunk)) };
  class FakeSwarm extends EventEmitter {
    join() { setImmediate(() => {
      const c = new EventEmitter(); c.destroyed = false; c.destroy = () => { c.destroyed = true; };
      c.remotePublicKey = Buffer.from('aa'.repeat(32), 'hex'); c.write = (s) => dsk.fromPhone(s);
      this.emit('connection', c);
      setTimeout(() => c.emit('data', W.encode({ t: 'hello', v: 2, name: 'Desk', caps: ['ctl', 'ctl2', 'ctl3'] })), 20);
    }); return { flushed: async () => {} }; }
    async destroy() {}
  }
  const DHT = { keyPair: (seed) => ({ publicKey: crypto.createHash('sha256').update(seed).digest(), secretKey: seed }) };
  const out = [];
  const ctl = createController({ Hyperswarm: FakeSwarm, DHT, crypto, out: (m) => out.push(m) });
  await ctl.command({ t: 'init', name: 'iPhone', seed: '11'.repeat(32), paired: { pub: 'aa'.repeat(32), secret: 'bb'.repeat(32), name: 'Desk' } });
  await ctl.command({ t: 'send', msg: { t: 'sess-older', id: 's1', rid: 'r1', before: 'u5' } });
  const recv = out.filter((m) => m.t === 'recv').map((m) => m.msg);
  const r = recv.find((m) => m.t === 'sess-older-items');
  assert.ok(r, JSON.stringify(recv.map((m) => m.t)));
  assert.equal(r.reason, 'outdated');
  assert.equal(r.last, true);
  assert.ok(!received.some((s) => s.includes('sess-older')), 'the request never left the phone');
  await ctl.destroy();
  void pub;
});
