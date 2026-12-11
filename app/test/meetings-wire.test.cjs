'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('../src/link-wire.js');
const { Link } = require('../src/link.js');

const PID = 'p-12345678-1234-1234-1234-123456789abc';
const MID = 'm-20261211-101500-ab12';
const SHA = 'a'.repeat(64);

test('meet-* requests are validated with strict ids', () => {
  assert.deepEqual(W.validateCtl({ t: 'meet-list', id: 'a1' }), { t: 'meet-list', id: 'a1' });
  assert.ok(W.validateCtl({ t: 'meet-get', id: 'a1', mid: MID, part: 'transcript' }));
  assert.ok(W.validateCtl({ t: 'meet-get', id: 'a1', mid: PID, part: 'analysis', cursor: 3 }));
  for (const bad of ['..', 'm-..', 'p-..', `${MID}/x`, 'm-20261211-101500-ab1', 'm-20261211-101500-AB12', 'a:b', `${PID}:x`, `${PID}\n`]) {
    assert.equal(W.validateCtl({ t: 'meet-get', id: 'a1', mid: bad, part: 'transcript' }), null, bad);
  }
  assert.equal(W.validateCtl({ t: 'meet-get', id: 'a1', mid: MID, part: 'summary' }), null);
  assert.equal(W.validateCtl({ t: 'meet-get', id: 'a1', mid: MID, part: 'analysis', cursor: -1 }), null);
  const begin = { t: 'meet-up-begin', id: 'u1', mid: PID, title: 'Standup', createdAt: 1, chunk: 1, size: 10, sha256: SHA, ext: 'm4a' };
  assert.ok(W.validateCtl(begin));
  assert.equal(W.validateCtl({ ...begin, mid: MID }), null, 'only phone ids upload');
  assert.equal(W.validateCtl({ ...begin, chunk: 1000 }), null);
  assert.equal(W.validateCtl({ ...begin, chunk: 0 }), null);
  assert.equal(W.validateCtl({ ...begin, ext: 'wav' }), null);
  assert.equal(W.validateCtl({ ...begin, sha256: 'xyz' }), null);
  assert.ok(W.validateCtl({ t: 'meet-up-data', mid: PID, chunk: 2, off: 0, data: Buffer.alloc(32 * 1024).toString('base64') }));
  assert.equal(W.validateCtl({ t: 'meet-up-data', mid: PID, chunk: 2, off: 0, data: 'x'.repeat(50 * 1024) }), null, 'oversize data');
  assert.equal(W.validateCtl({ t: 'meet-up-data', mid: PID, chunk: 2, off: 0, data: '!!' }), null);
  assert.ok(W.validateCtl({ t: 'meet-up-end', id: 'u2', mid: PID, chunk: 1 }));
  assert.ok(W.validateCtl({ t: 'meet-up-done', id: 'u3', mid: PID, chunks: 3, durationMs: 1000 }));
  assert.equal(W.validateCtl({ t: 'meet-up-done', id: 'u3', mid: PID, chunks: 1000, durationMs: 1000 }), null);
});

test('meet-list replies keep allow-listed fields and at most 100 rows', () => {
  const items = Array.from({ length: 130 }, (_, i) => ({ id: `m-20261211-101500-${(i % 16).toString(16)}b12`, title: 'T', state: 'ready', secret: 'x', createdAt: 5 }));
  const r = W.validateCtl({ t: 'meet-list', id: 'a', items: [...items, { id: '../x', state: 'ready' }] });
  assert.equal(r.items.length, 100);
  assert.equal(r.items[0].secret, undefined);
  assert.equal(W.validateCtl({ t: 'meet-changed', row: { id: '..', state: 'ready' } }), null);
  assert.equal(W.validateCtl({ t: 'meet-changed', row: items[0] }).row.state, 'ready');
});

test('long multibyte transcript and analysis pages all fit the 48 KB budget and 64 KB frame', () => {
  const text = 'Toplantıda şunları konuştuk: öğrenci çalışması ğüşiöç. '.repeat(40);   // 2-byte UTF-8 heavy
  const segments = Array.from({ length: 400 }, (_, i) => ({ id: i, ch: 'phone', start: i, end: i + 1, text }));
  let cursor = 0; const seen = []; let pages = 0;
  for (;;) {
    const f = W.meetPageTranscript(PID, 'g1', segments, cursor);
    const line = W.encode(W.validateCtl(f));
    assert.ok(line, 'frame encodes');
    assert.ok(Buffer.byteLength(line) <= W.MEET_PAGE_BUDGET, `page ${pages} is ${Buffer.byteLength(line)}`);
    seen.push(...f.data.segments); pages++;
    if (f.last) { assert.equal(f.next, undefined); break; }
    assert.ok(f.next > cursor);
    cursor = f.next;
  }
  assert.ok(pages > 3);
  assert.deepEqual(seen, segments);   // nothing truncated, nothing repeated
  const analysis = { summary: text, decisions: segments.slice(0, 150).map((s) => ({ text: s.text, at: s.start })), action_items: [], topics: ['a', 'b'] };
  cursor = 0; const got = { decisions: [], topics: [] }; pages = 0;
  for (;;) {
    const f = W.meetPageAnalysis(PID, 'g2', analysis, cursor);
    const line = W.encode(W.validateCtl(f));
    assert.ok(line && Buffer.byteLength(line) <= W.MEET_PAGE_BUDGET);
    if (f.data.summary !== undefined) got.summary = f.data.summary;
    got.decisions.push(...(f.data.decisions || [])); got.topics.push(...(f.data.topics || [])); pages++;
    if (f.last) break;
    cursor = f.next;
  }
  assert.ok(pages > 1);
  assert.equal(got.summary, analysis.summary);
  assert.deepEqual(got.decisions, analysis.decisions);
  assert.deepEqual(got.topics, ['a', 'b']);
  const empty = W.meetPageTranscript(PID, 'g3', [], 0);
  assert.equal(empty.last, true);
});

test("cap 'meetings' is advertised on darwin only and CTL_CAPS is unchanged", () => {
  assert.ok(!W.CTL_CAPS.includes('meetings'));
  const kp = () => ({ publicKey: Buffer.alloc(32, 1), secretKey: Buffer.alloc(64, 2) });
  const mk = (platform) => new Link({ keyPair: kp(), name: 'Desk', platform, log: () => {} });
  const mac = mk('darwin'); const lin = mk('linux');
  assert.ok(mac.helloCaps().includes('meetings'));
  assert.ok(!lin.helloCaps().includes('meetings'));
  assert.deepEqual(lin.helloCaps(), W.CTL_CAPS);
  assert.ok(!W.CTL_CAPS.includes('meetings'));
  for (const l of [mac, lin]) l.destroy();
});
