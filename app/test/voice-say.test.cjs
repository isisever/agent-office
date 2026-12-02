const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('../src/voice-say.js');
const C = require('../src/chat.js');

test('extractSay: one block is taken and removed from the text', () => {
  const r = V.extractSay('<say>Tamam, baktım. Hazır.</say>\n\nDetay: **burada**.');
  assert.equal(r.say, 'Tamam, baktım. Hazır.');
  assert.equal(r.rest, 'Detay: **burada**.');
  assert.equal(r.found, true);
});
test('extractSay: a second block is never spoken but never shown; an unclosed one (streaming) is hidden', () => {
  const r = V.extractSay('<say>One.</say> text <say>Two.</say> more');
  assert.equal(r.say, 'One.');
  assert.ok(!/say/i.test(r.rest));
  assert.equal(V.extractSay('hello <say>Partial reply').rest, 'hello');
  assert.equal(V.extractSay('plain').found, false);
  assert.equal(V.extractSay('stray </say> tag').rest, 'stray  tag');
});
test('fallbackSummary: first two sentences, markdown and code stripped, capped at 350', () => {
  const t = '# Title\n\n```js\nconst a = 1;\n```\nI fixed **the bug** in `main.js` (see https://x.io/a). It works now. Third one.';
  assert.equal(V.fallbackSummary(t), 'Title I fixed the bug in (see ). It works now.');
  const long = `${'word '.repeat(200)}.`;
  assert.ok(V.fallbackSummary(long).length <= 350);
  assert.equal(V.fallbackSummary('```x```'), '');
});
test('plainSpeech drops paths and tables', () => {
  assert.ok(!V.plainSpeech('see /Users/a/b/c.js now').includes('/Users'));
  assert.equal(V.plainSpeech('| a | b |\n|---|---|\nok'), 'ok');
});
test('speechFor: say first, fallback when missing or empty, capped', () => {
  assert.deepEqual(V.speechFor('<say>Merhaba.</say> x'), { text: 'Merhaba.', fromSay: true });
  assert.deepEqual(V.speechFor('Done it. Really. Yes.'), { text: 'Done it. Really.', fromSay: false });
  assert.equal(V.speechFor('<say> </say>Body here.').fromSay, false);
  assert.ok(V.speechFor(`<say>${'a '.repeat(400)}</say>`).text.length <= 350);
});
test('voice instruction: appended after the words, stripped again, marks the item voice', () => {
  const sent = V.withVoiceInstruction('  Bugünkü durum ne?  ');
  assert.ok(sent.startsWith('Bugünkü durum ne?\n\n[voice-mode] '));
  assert.ok(sent.includes('"sen", never "siz"'));
  assert.ok(sent.includes('Begin every reply with exactly one <say>...</say> block'));
  assert.deepEqual(V.stripVoiceInstruction(sent), { text: 'Bugünkü durum ne?', voice: true });
  assert.deepEqual(V.stripVoiceInstruction('typed'), { text: 'typed', voice: false });
  assert.equal(V.withVoiceInstruction('  '), '');
});
test('chatItems: voice user message hides the instruction; assistant <say> never shows raw', () => {
  const line = (o) => `${JSON.stringify({ timestamp: '2026-11-16T10:00:00.000Z', ...o })}\n`;
  const text = line({ type: 'user', uuid: 'u1', message: { role: 'user', content: V.withVoiceInstruction('Merhaba') } }) +
    line({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: '<say>Selam.</say>\n\nDetay.' }] } }) +
    line({ type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: '<say>Sadece bu.</say>' }] } });
  const items = C.chatItems(text);
  assert.equal(items[0].text, 'Merhaba');
  assert.equal(items[0].voice, true);
  assert.deepEqual([items[1].text, items[1].say], ['Detay.', 'Selam.']);
  assert.deepEqual([items[2].text, items[2].say], ['Sadece bu.', undefined]);
});
