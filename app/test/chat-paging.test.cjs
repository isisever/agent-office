// Paging over a transcript larger than 16 MB: the last page loads, older pages page back without gaps or duplicates.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../src/chat.js');

const line = (o) => `${JSON.stringify({ timestamp: '2026-11-16T10:00:00.000Z', ...o })}\n`;
const user = (n, extra = '') => line({ type: 'user', uuid: `u${n}`, message: { role: 'user', content: `message ${n} ${extra}` } });
const pad = (kb) => line({ type: 'attachment', attachment: { blob: 'x'.repeat(kb * 1024) } });

function build(count) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-page-'));
  const f = path.join(dir, 's.jsonl');
  const fd = fs.openSync(f, 'w');
  for (let n = 0; n < count; n++) { fs.writeSync(fd, user(n)); if (n % 10 === 9) fs.writeSync(fd, pad(256)); }
  fs.closeSync(fd);
  return f;
}
const numbers = (items) => items.filter((i) => i.kind === 'user').map((i) => Number(/message (\d+)/.exec(i.text)[1]));

test('readChatOlder pages a transcript over 16 MB back to the start with no gaps or duplicates', () => {
  const f = build(800);   // 80 paddings of 256 KB = 20 MB
  assert.ok(fs.statSync(f).size > 16 * 1024 * 1024);
  let r = C.readChat(f, null);
  let first = r.items;
  while (r.more) { r = C.readChat(f, r.cursor); first = first.concat(r.items); }
  let head = C.readChat(f, null).head;
  assert.ok(head > 0);
  const got = numbers(first);
  assert.equal(got[got.length - 1], 799);
  const seen = [...got];
  let pages = 0;
  for (let done = false; !done; pages++) {
    const o = C.readChatOlder(f, head);
    assert.ok(o.head < head, 'every page moves back');
    seen.unshift(...numbers(o.items));
    head = o.head; done = o.done;
  }
  assert.ok(pages > 3);
  assert.deepEqual(seen, Array.from({ length: 800 }, (_, i) => i));
  assert.equal(head, 0);
});

test('readChatOlder: a line longer than a page widens the window and nothing is lost', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-page-'));
  const f = path.join(dir, 's.jsonl');
  fs.writeFileSync(f, user(0) + user(1, 'y'.repeat(3000)) + user(2));
  const size = fs.statSync(f).size;
  const seen = [];
  let head = size;
  for (let n = 0; head > 0 && n < 10; n++) { const o = C.readChatOlder(f, head, fs, {}, 1000); assert.ok(o.head < head); seen.unshift(...numbers(o.items)); head = o.head; }
  assert.equal(head, 0);
  assert.deepEqual(seen, [0, 1, 2]);
});

test('readChatOlder: a partial first line and a missing file are handled', () => {
  const f = build(30);
  const o = C.readChatOlder(f, fs.statSync(f).size, fs, {}, 5000);
  assert.ok(o.items.every((i) => typeof i.text === 'string' || i.kind));
  assert.deepEqual(C.readChatOlder('/nonexistent/x.jsonl', 100), { items: [], head: 100, done: false });
  assert.deepEqual(C.readChatOlder(f, 0), { items: [], head: 0, done: true });
});
