// Link op sess-older (v3.207): older messages of a long transcript for a phone, no gaps, trimmed like sess-items.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../src/chat.js');
const L = require('../src/link-core.js');
const W = require('../src/link-wire.js');

const line = (o) => `${JSON.stringify({ timestamp: '2026-11-16T10:00:00.000Z', ...o })}\n`;
const user = (n) => line({ type: 'user', uuid: `u${n}`, message: { role: 'user', content: `message ${n}` } });
const pad = (kb) => line({ type: 'attachment', attachment: { blob: 'x'.repeat(kb * 1024) } });
function build(count) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sess-older-')), 's.jsonl');
  const fd = fs.openSync(f, 'w');
  for (let n = 0; n < count; n++) { fs.writeSync(fd, user(n)); if (n % 10 === 9) fs.writeSync(fd, pad(256)); }
  fs.closeSync(fd);
  return f;
}
const nums = (items) => items.filter((i) => i.kind === 'user').map((i) => Number(/message (\d+)/.exec(i.text)[1]));

test('sess-older pages back to the start with no gaps; first request fills what the backfill left out', () => {
  const f = build(800);
  let r = C.readChat(f, null); let all = r.items;
  while (r.more) { r = C.readChat(f, r.cursor); all = all.concat(r.items); }
  const have = C.linkItems(all).slice(-50);   // the phone shows only the last 50
  const seen = nums(have);
  let res = C.linkOlder(f, { before: have[0].key });
  assert.ok(res.head > 0 && !res.done);
  seen.unshift(...nums(res.items));
  for (let n = 0; !res.done && n < 100; n++) { res = C.linkOlder(f, { head: res.head }); seen.unshift(...nums(res.items)); }
  assert.ok(res.done);
  assert.deepEqual(seen, Array.from({ length: 800 }, (_, i) => i));
});

test('a short transcript has nothing older; frames carry head, done, last and stay under the frame size', () => {
  const f = build(5);
  const res = C.linkOlder(f, {});
  assert.equal(res.done, true);
  assert.deepEqual(res.items, []);
  const big = Array.from({ length: 300 }, (_, i) => ({ key: `k${i}`, at: 1, kind: 'user', text: 'y'.repeat(2000) }));
  const frames = L.sessOlderFrames('s1', 'r1', big, 1234, false);
  assert.ok(frames.length > 1);
  assert.equal(frames.filter((x) => x.last).length, 1);
  assert.ok(frames[frames.length - 1].last);
  for (const x of frames) { assert.equal(x.t, 'sess-older-items'); assert.equal(x.head, 1234); assert.ok(Buffer.byteLength(JSON.stringify(x)) < 64 * 1024); }
  assert.equal(L.sessOlderFrames('s1', 'r1', [], 0, true)[0].last, true);
  assert.equal(L.sessOlderRefused('s1', 'r1', 'bogus').reason, 'no-session');
});

test('sess-older validates and the cap is advertised', () => {
  assert.deepEqual(L.validateMessage({ t: 'sess-older', id: 's1', rid: 'r1', head: 10, before: 'u5' }), { t: 'sess-older', id: 's1', rid: 'r1', head: 10, before: 'u5' });
  assert.equal(L.validateMessage({ t: 'sess-older', id: 's1' }), null);
  assert.equal(L.validateMessage({ t: 'sess-older', id: 's1', rid: 'r1', head: -1 }), null);
  assert.ok(W.CTL_CAPS.includes('sess-older'));
});
