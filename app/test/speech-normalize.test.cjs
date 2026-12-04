'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/speech-normalize.js');

test('code, inline code and fences are removed', () => {
  assert.equal(S.normalizeSpeech('Run `npm test` now.\n```js\nconst a = 1;\n```\nDone.'), 'Run now. Done.');
  assert.equal(S.normalizeSpeech('Before\n```\nunclosed code'), 'Before');
});
test('markdown syntax goes, link text stays, targets go', () => {
  assert.equal(S.normalizeSpeech('## Başlık\n**Kalın** ve _eğik_ > alıntı, [rehber](https://a.io/x?y=1) bak.'), 'Başlık. Kalın ve eğik alıntı, rehber bak.');
});
test('bare URLs, paths and hashes are dropped; plain numbers stay', () => {
  const t = S.normalizeSpeech('See https://example.com/a/b?c=d and /Users/me/proj/src/main.js, ~/x/y, src/app/main.js, commit 3f2a9c1d8e done. 12345678 items.');
  assert.ok(!/https|Users|src|3f2a|~/.test(t), t);
  assert.ok(t.includes('12345678 items'));
  assert.equal(S.normalizeSpeech('id 550e8400-e29b-41d4-a716-446655440000 ok'), 'id ok');
});
test('bullets become sentences, tables become clauses, whitespace collapses', () => {
  assert.equal(S.normalizeSpeech('Yaptıklarım:\n- Testi yazdım\n- Hatayı düzelttim;\n1. Bitti'), 'Yaptıklarım: Testi yazdım. Hatayı düzelttim. Bitti.');
  assert.equal(S.normalizeSpeech('| a | b |\n|---|---|\n| 1 | 2 |'), 'a, b. 1, 2.');
});
test('URL-heavy markdown reply (English)', () => {
  const t = '## Release\n\nI published the build. Details:\n\n- [Notes](https://github.com/o/r/releases/tag/v1.2.7)\n- Asset: https://github.com/o/r/releases/download/v1.2.7/App.dmg\n- Commit `9869063`, file `app/src/main.js`\n\nSee /private/tmp/ao12/log.txt.';
  const out = S.spokenSummary(t);
  assert.ok(!/http|github|\/|9869063|`|#|\[/.test(out), out);
  assert.ok(out.length > 0);
});
test('Turkish URL-heavy reply: first paragraph preferred', () => {
  const t = 'Sürümü yayınladım, her şey yolunda.\n\n- İndirme: https://example.com/indir/App.dmg\n- Dosya: app/src/main.js\n\nAyrıntılar için bakınız https://example.com/notlar';
  assert.equal(S.spokenSummary(t), 'Sürümü yayınladım, her şey yolunda.');
});
test('TL;DR line wins over the first paragraph', () => {
  assert.equal(S.spokenSummary('Long intro paragraph that goes on and on about things.\n\nTL;DR: it works and tests pass.\n\nMore.'), 'it works and tests pass.');
  assert.equal(S.spokenSummary('Giriş uzun uzun anlatıyor.\n\n**Özet:** Hata düzeldi, testler geçti.'), 'Hata düzeldi, testler geçti.');
});
test('a heading or list first paragraph falls back to the whole text', () => {
  assert.equal(S.spokenSummary('# Plan\n- one\n- two'), 'Plan. one. two.');
});
test('cap at about 600 characters, at a sentence end', () => {
  const t = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} ends here.`).join(' ');
  const out = S.spokenSummary(t);
  assert.ok(out.length <= 600 && out.endsWith('.') && !out.endsWith('…'), out.length);
  const noStop = S.spokenSummary('word '.repeat(300));
  assert.ok(noStop.length <= 601 && noStop.endsWith('…'));
});
test('empty and code-only input give an empty string', () => {
  assert.equal(S.spokenSummary(''), '');
  assert.equal(S.spokenSummary('```x```'), '');
  assert.equal(S.spokenSummary(null), '');
});

test('words made of a-f letters survive; mixed hex ids go', () => {
  assert.equal(S.normalizeSpeech('The defaced facade, id 3f2a9c1d8e.'), 'The defaced facade, id.');
});
test('emoji and pictographs are removed', () => {
  assert.equal(S.normalizeSpeech('Done \u{1F389}\u{2705} \u{1F468}‍\u{1F469} fine ❤️'), 'Done fine');
});
test('a lone numbered line keeps its number; a run of list lines becomes sentences', () => {
  assert.equal(S.normalizeSpeech('Bunu 2. sürüm olarak yayınla.\n2. sürüm hazır.'), 'Bunu 2. sürüm olarak yayınla. 2. sürüm hazır.');
  assert.equal(S.normalizeSpeech('1. Birinci\n2. İkinci'), 'Birinci. İkinci.');
});
