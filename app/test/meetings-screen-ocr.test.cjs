// Meetings screen text: node --test app/test/meetings-screen-ocr.test.cjs (the OCR binary and the screen capture are mocked)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const SO = require('../src/meetings/screen-ocr.js');
const AC = require('../src/meetings/analysis-core.js');
const AFTER = require('../scripts/after-pack.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ao-screen-test-'));

test('similarity: identical, near-identical and different texts', () => {
  assert.equal(SO.similarity('a b c', 'a b c'), 1);
  assert.equal(SO.similarity('', ''), 1);
  assert.equal(SO.similarity('a b', ''), 0);
  assert.ok(SO.similarity('one two three four five six seven eight nine ten', 'one two three four five six seven eight nine eleven') >= 0.9);
  assert.ok(SO.similarity('budget plan 2027', 'completely different words here') < 0.2);
});

test('dedupe: a frame >= 90% similar to the previous kept frame is dropped, the rest stay', () => {
  const base = 'agenda item one budget review quarterly numbers revenue cost margin growth forecast';
  const out = SO.dedupe([{ t: 0, text: base }, { t: 20, text: `${base} extra` }, { t: 40, text: 'totally new slide about hiring plans and roadmap' }, { t: 60, text: base }]);
  assert.deepEqual(out.map((e) => e.t), [0, 40, 60]);
});

test('jsonl: append, read back, skip a torn last line, cap entry size', () => {
  const dir = tmp();
  SO.appendEntry(dir, { t: 12.4, text: ' Toplantı gündemi \n\n Şirket bütçesi ' });
  SO.appendEntry(dir, { t: 40, text: 'x'.repeat(10000) });
  fs.appendFileSync(path.join(dir, SO.FILE), '{"t": 5, "te');
  const got = SO.readEntries(dir);
  assert.equal(got.length, 2);
  assert.deepEqual(got[0], { t: 12, text: 'Toplantı gündemi\nŞirket bütçesi' });
  assert.equal(got[1].text.length, 4000);
  assert.equal((fs.statSync(path.join(dir, SO.FILE)).mode & 0o777), 0o600);
  assert.deepEqual(SO.readEntries(path.join(dir, 'missing')), []);
});

test('sample: cap respected, evenly spaced, first and last kept, repeated lines dropped', () => {
  const entries = Array.from({ length: 100 }, (_, i) => ({ t: i * 20, text: `slide ${i} ${'word'.repeat(60)} unique${i}` }));
  const picked = SO.sample(entries, 3000);
  const total = picked.reduce((n, e) => n + e.text.length + 10, 0);
  assert.ok(total <= 3000, `total ${total}`);
  assert.ok(picked.length > 3 && picked.length < 100);
  assert.equal(picked[0].t, 0);
  assert.equal(picked[picked.length - 1].t, 1980);
  const gaps = picked.slice(1).map((e, i) => e.t - picked[i].t);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 60, 'roughly even spacing');
  const dup = SO.sample([{ t: 0, text: 'Same header\nline a' }, { t: 20, text: 'Same header\nline b' }]);
  assert.equal(dup[1].text, 'line b');
});

test('promptSection: empty without entries, capped at 12k, with mm:ss stamps', () => {
  assert.equal(SO.promptSection([]), '');
  const many = Array.from({ length: 400 }, (_, i) => ({ t: i * 20, text: `${'lorem ipsum'.repeat(80)} n${i}` }));
  const s = SO.promptSection(many);
  assert.ok(s.length <= SO.MAX_PROMPT_CHARS + 400, `length ${s.length}`);
  assert.match(s, /^Screen text \(/);
  assert.match(s, /\[00:00\]/);
  assert.match(SO.promptSection([{ t: 125, text: 'hello there' }]), /\[02:05\]\nhello there/);
});

test('prompts: screen text reaches the summary system prompt note and the Ask input', () => {
  const section = SO.promptSection([{ t: 5, text: 'Q3 revenue slide' }]);
  assert.match(AC.qaInput({ segments: [] }, {}, [], 'what was on screen?', 'en', section), /Screen text[\s\S]*Q3 revenue slide[\s\S]*Question: what was on screen\?/);
  assert.doesNotMatch(AC.qaInput({ segments: [] }, {}, [], 'q', 'en'), /Screen text/);
  assert.match(AC.systemPrompt({ lang: 'en', hasScreen: true }), /Screen text/);
  assert.doesNotMatch(AC.systemPrompt({ lang: 'en' }), /Screen text/);
});

test('recorder: mocked capture + OCR keep distinct frames, skip similar ones, delete the temp image', async () => {
  const dir = tmp();
  const tmpRoot = tmp();
  const texts = ['Toplantı gündemi bütçe planı', 'Toplantı gündemi bütçe planı', 'Yeni slayt: satış rakamları ve hedefler', ''];
  let n = 0;
  const seenFiles = [];
  const rec = SO.createRecorder({
    dir, tmpRoot, elapsedMs: () => n * 20000,
    capture: async () => Buffer.from('png-bytes'),
    ocr: async (file) => { seenFiles.push(file); assert.ok(fs.existsSync(file)); return texts[n++]; },
  });
  const kept = [await rec.tick(), await rec.tick(), await rec.tick(), await rec.tick()];
  assert.deepEqual(kept, [true, false, true, false]);
  assert.deepEqual(SO.readEntries(dir).map((e) => e.t), [0, 40]);
  assert.equal(seenFiles.length, 4);
  assert.deepEqual(fs.readdirSync(tmpRoot), [], 'no temp image left behind');
  assert.ok(!fs.readdirSync(dir).some((f) => /\.(png|jpe?g|mov|mp4)$/i.test(f)), 'no image in the meeting folder');
});

test('recorder: OCR failure and paused recording never throw and leave no temp image', async () => {
  const dir = tmp();
  const tmpRoot = tmp();
  const errors = [];
  let paused = false;
  const rec = SO.createRecorder({ dir, tmpRoot, elapsedMs: () => 0, isPaused: () => paused, onError: (e) => errors.push(e), capture: async () => Buffer.from('x'), ocr: async () => { throw new Error('boom'); } });
  assert.equal(await rec.tick(), false);
  assert.equal(errors.length, 1);
  assert.deepEqual(fs.readdirSync(tmpRoot), []);
  paused = true;
  assert.equal(await rec.tick(), false);
  assert.equal(errors.length, 1, 'paused: no capture attempted');
  rec.stop();
  assert.equal(await rec.tick(), false);
});

test('recorder: a resumed meeting dedupes against the last stored frame', async () => {
  const dir = tmp();
  SO.appendEntry(dir, { t: 0, text: 'same slide text here' });
  const rec = SO.createRecorder({ dir, elapsedMs: () => 5000, capture: async () => Buffer.from('x'), ocr: async () => 'same slide text here' });
  assert.equal(await rec.tick(), false);
});

test('settings: interval is clamped', () => {
  assert.equal(SO.clampInterval(1), SO.MIN_INTERVAL_SEC);
  assert.equal(SO.clampInterval(99999), SO.MAX_INTERVAL_SEC);
  assert.equal(SO.clampInterval('abc'), SO.DEFAULT_INTERVAL_SEC);
  const { cleanSettings } = require('../src/meetings/ipc.js');
  const s = cleanSettings({ screenText: false, screenIntervalSec: 45 }, { lang: 'auto', analysisModel: 'sonnet', screenText: true, screenIntervalSec: 20 });
  assert.equal(s.screenText, false);
  assert.equal(s.screenIntervalSec, 45);
});

test('after-pack gate: a mac package needs Resources/ocr/ao-ocr', () => {
  assert.equal(AFTER.missingOcr({ resourceFiles: ['/app.asar'], platform: 'darwin' }).length, 1);
  assert.deepEqual(AFTER.missingOcr({ resourceFiles: ['/ocr/ao-ocr'], platform: 'darwin' }), []);
  assert.deepEqual(AFTER.missingOcr({ resourceFiles: [], platform: 'win32' }), []);
});

test('helper binary (macOS, when built): recognizes Turkish text of a generated image', { skip: process.platform !== 'darwin' || !SO.helperPath() }, async () => {
  const png = '/private/tmp/ao-ocr-test/shot.png';
  if (!fs.existsSync(png)) return;
  const text = await SO.helperOcr(SO.helperPath())(png);
  assert.match(text, /gündemi/);
});
