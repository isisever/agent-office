// Regression: a long session padded with big non-message lines (attachment, api-request-blob) must still show its text.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../src/chat.js');

const line = (o) => `${JSON.stringify({ timestamp: '2026-11-16T10:00:00.000Z', ...o })}\n`;
const user = (content, extra = {}) => line({ type: 'user', uuid: `u${Math.random()}`, message: { role: 'user', content }, ...extra });
const assistant = (content, extra = {}) => line({ type: 'assistant', uuid: `a${Math.random()}`, message: { role: 'assistant', content }, ...extra });
const pad = (kb) => line({ type: 'attachment', attachment: { blob: 'x'.repeat(kb * 1024) } });
const tool = (n) => assistant([{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command: `grep ${n}` } }])
  + user([{ type: 'tool_result', tool_use_id: `t${n}`, content: 'ok' }]);

test('readChat: text before a window full of tool cards and padding is still shown, with the compaction divider', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-pad-'));
  const f = path.join(dir, 's.jsonl');
  let body = user('check the live differences') + assistant([{ type: 'text', text: 'Looking at it now.' }])
    + user('summary of the earlier conversation', { isCompactSummary: true })
    + user('continue please') + assistant([{ type: 'text', text: 'Continuing after the compaction.' }]);
  for (let n = 0; n < 4; n++) body += pad(150) + tool(n);   // > 512 KB of padding after the last text
  fs.writeFileSync(f, body);
  assert.ok(fs.statSync(f).size > C.TAIL);
  let r = C.readChat(f, null);
  let items = r.items;
  while (r.more) { r = C.readChat(f, r.cursor); items = items.concat(r.items); }
  const texts = items.filter((i) => i.kind === 'user' || i.kind === 'assistant').map((i) => i.text);
  assert.ok(texts.includes('continue please'));
  assert.ok(texts.includes('Continuing after the compaction.'));
  assert.ok(items.some((i) => i.kind === 'note' && i.note === 'compact'));
  assert.equal(items.filter((i) => i.kind === 'tool').length, 4);
});
