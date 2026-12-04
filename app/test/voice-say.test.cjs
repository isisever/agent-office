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
test('extractSay: the leading closed block is the spoken part; stray tags later in the text are removed but their inner text is kept', () => {
  const r = V.extractSay('<say>One.</say> text <say>Two.</say> more');
  assert.equal(r.say, 'One.');
  assert.equal(r.rest, 'text Two. more');
  const doc = 'Use a `<say>` block. Then the rest of the sentence stays.';
  assert.equal(V.extractSay(doc).rest, 'Use a `` block. Then the rest of the sentence stays.');
  assert.equal(V.extractSay('hello <say>Partial reply').rest, 'hello Partial reply');
  assert.equal(V.extractSay('<say>never closed').found, false);
  assert.equal(V.extractSay('plain').found, false);
});
test('chatItems: normal text mentioning <say> is intact; a voice turn shows say as a separate line', () => {
  const line = (o) => JSON.stringify(o);
  const typed = [line({ type: 'user', uuid: 'u1', message: { content: 'how does it work?' } }), line({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'Wrap it in a <say>block. Then more.' }] } })].join('\n');
  assert.equal(C.chatItems(typed).find((i) => i.kind === 'assistant').text, 'Wrap it in a <say>block. Then more.');
  const spoken = [line({ type: 'user', uuid: 'u2', message: { content: V.withVoiceInstruction('status?') } }), line({ type: 'assistant', uuid: 'a2', message: { content: [{ type: 'text', text: '<say>All good.</say>\n\nDetails here.' }] } })].join('\n');
  const it = C.chatItems(spoken).find((i) => i.kind === 'assistant');
  assert.equal(it.say, 'All good.');
  assert.equal(it.text, 'Details here.');
});
test('turn queue: the voice mark belongs to the turn, results settle in order', () => {
  const q = V.createTurnQueue();
  q.push('c', false); q.push('c', true);
  assert.equal(q.settle('c', { result: 'typed answer' }), null);
  assert.deepEqual(q.settle('c', { result: '<say>Spoken.</say> more' }), { chatId: 'c', say: 'Spoken.', text: 'more' });
  assert.equal(q.settle('c', { result: 'stray' }), null);
});
test('turn queue: error, Stop and exit always release a voice turn', () => {
  const q = V.createTurnQueue();
  q.push('c', true);
  assert.deepEqual(q.settle('c', { is_error: true, result: 'boom' }), { chatId: 'c', say: '', text: '', error: true });
  q.push('c', true); q.push('c', false); q.push('c', true);
  assert.deepEqual(q.abort('c'), [V.errorReplyPayload('c'), V.errorReplyPayload('c')]);
  assert.equal(q.pending('c'), 0);
});
test('fallbackSummary: markdown and code stripped, capped at 600', () => {
  const t = '# Title\n\n```js\nconst a = 1;\n```\nI fixed **the bug** in `main.js` (see https://x.io/a). It works now. Third one.';
  assert.equal(V.fallbackSummary(t), 'Title. I fixed the bug in. It works now. Third one.');
  const long = `${'word '.repeat(200)}.`;
  assert.ok(V.fallbackSummary(long).length <= 601);
  assert.equal(V.fallbackSummary('```x```'), '');
});
test('plainSpeech drops paths and tables', () => {
  assert.ok(!V.plainSpeech('see /Users/a/b/c.js now').includes('/Users'));
  assert.equal(V.plainSpeech('| a | b |\n|---|---|\nok'), 'a, b. ok');
});
test('speechFor: say first, fallback when missing or empty, capped', () => {
  assert.deepEqual(V.speechFor('<say>Merhaba.</say> x'), { text: 'Merhaba.', fromSay: true });
  assert.deepEqual(V.speechFor('Done it. Really. Yes.'), { text: 'Done it. Really. Yes.', fromSay: false });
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
test('terminal hint: one line after the words, stripped again, speech takes the <say> block', () => {
  const sent = V.withTermInstruction('merhaba\nnasılsın');
  assert.ok(!sent.includes('\n') && sent.startsWith('merhaba nasılsın [voice-mode'));
  assert.deepEqual(V.stripVoiceInstruction(sent), { text: 'merhaba nasılsın', voice: true });
  assert.equal(V.replyPayload('t', '<say>İyiyim, sen nasılsın?</say>\nDetay https://x.io/a').say, 'İyiyim, sen nasılsın?');
  assert.equal(V.replyPayload('t', 'Tamam. Bakınız /a/b/c.js 3f2a9c1d8e').say, 'Tamam. Bakınız');
});
test('terminal hint is skipped for slash commands', () => {
  assert.equal(V.withTermInstruction('/clear'), '/clear');
  assert.ok(V.withTermInstruction('merhaba').includes('[voice-mode'));
});
