'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const VC = require('../src/voice-core.js');
const C = require('../src/meetings/stt-core.js');

test('serverArgs: no -nt, keeps --port with a .sock host, vad flags, validation', () => {
  const a = C.serverArgs({ modelPath: '/m.bin', vadPath: '/v.bin', host: '/tmp/x/s.sock', port: 8080, lang: 'tr', threads: 12 });
  assert.ok(!a.includes('-nt'));
  assert.deepEqual(a.slice(0, 6), ['-m', '/m.bin', '--host', '/tmp/x/s.sock', '--port', '8080']);
  assert.ok(a.includes('--vad') && a[a.indexOf('-vm') + 1] === '/v.bin' && a[a.indexOf('-l') + 1] === 'tr' && a[a.indexOf('-t') + 1] === '8');
  assert.throws(() => C.serverArgs({ modelPath: '/m', host: 'rel.sock' }), /host/);
  assert.throws(() => C.serverArgs({ modelPath: '/m', host: '0.0.0.0' }), /host/);
  assert.throws(() => C.serverArgs({ modelPath: '/m', lang: 'de' }), /lang/);
});

test('model table: size+sha256 per entry, separate VAD_REVISION', () => {
  for (const m of [...Object.values(C.MODELS), C.VAD_MODEL]) {
    assert.match(m.sha256, /^[0-9a-f]{64}$/); assert.ok(m.size > 0); assert.match(m.revision, /^[0-9a-f]{40}$/);
  }
  assert.equal(C.MODELS['large-v3'].size, 3095033483);
  assert.match(C.VAD_REVISION, /^[0-9a-f]{40}$/);
  assert.notEqual(C.VAD_REVISION, VC.HF_REVISION);
  assert.equal(C.VAD_MODEL.repo, 'ggml-org/whisper-vad');
  assert.ok(C.modelUrl(C.VAD_MODEL).includes(`/resolve/${C.VAD_REVISION}/ggml-silero-v5.1.2.bin`));
  assert.equal(C.MODELS[C.FAST_MODEL].sha256, VC.MODELS['large-v3-turbo-q5_0'].sha256);
});

test('slices: 10 min with 2 s overlap, aligned byte ranges', () => {
  assert.deepEqual(C.slices(0), []);
  assert.equal(C.slices(600).length, 1);
  const s = C.slices(1500);
  assert.equal(s.length, 3);
  assert.equal(s[1].startSec, 598); assert.equal(s[2].startSec, 1196); assert.equal(s[2].endSec, 1500);
  for (const x of s) assert.equal(x.startByte % 2, 0);
  assert.equal(s[1].startByte, 598 * 32000);
});

test('parseWav clips to the real file size; parseVerbose shifts times; dropOverlap', () => {
  const buf = Buffer.concat([VC.wavHeader(1000000), Buffer.alloc(64000)]);
  assert.equal(C.parseWav(buf.subarray(0, 4096), buf.length).dataBytes, 64000);
  const p = C.parseVerbose({ language: 'turkish', segments: [{ start: 1, end: 2.5, text: ' Merhaba  dünya ' }, { start: 3, end: 3.5, text: ' ' }] }, 10);
  assert.deepEqual(p.segments, [{ start: 11, end: 12.5, text: 'Merhaba dünya' }]);
  assert.equal(p.language, 'turkish');
  assert.equal(C.parseVerbose({ text: 'x', duration: 2 }, 5).segments[0].end, 7);
  assert.deepEqual(C.dropOverlap([{ start: 598.5 }, { start: 601 }], 598).map((s) => s.start), [601]);
});

test('mergeChannels: ordering, ids, single channel pass-through, bleed dedupe', () => {
  const mic = [{ start: 5, end: 7, text: 'The release is planned for Friday' }, { start: 1, end: 2, text: 'Merhaba' }];
  const sys = [{ start: 5.2, end: 7.1, text: 'the release is planned for friday!' }, { start: 9, end: 10, text: 'Tamam' }];
  const m = C.mergeChannels(mic, sys);
  assert.deepEqual(m.map((s) => s.start), [1, 5, 5.2, 9]);
  assert.deepEqual(m.map((s) => s.id), ['s1', 's2', 's3', 's4']);
  assert.equal(m[1].dup, true); assert.equal(m[2].dup, undefined); assert.equal(m[0].dup, undefined);
  const one = C.mergeChannels(mic, null);
  assert.ok(one.every((s) => s.ch === 'mic' && !s.dup));
  // time overlap but different words: not bleed
  assert.equal(C.mergeChannels([{ start: 1, end: 3, text: 'tamamen farklı bir cümle' }], [{ start: 1, end: 3, text: 'hello there' }])[0].dup, undefined);
  assert.ok(C.phoneSegments([{ start: 2, end: 3, text: 'b' }, { start: 1, end: 2, text: 'a' }]).every((s) => s.ch === 'phone'));
});

test('filterHallucinations: silence phrases and 3+ verbatim repeats', () => {
  const seg = (t) => ({ start: 0, end: 1, text: t });
  const out = C.filterHallucinations([seg('Altyazı M.K.'), seg('Thank you for watching!'), seg('[BLANK_AUDIO]'), seg('Evet'), seg('Evet'), seg('Evet'), seg('evet.'), seg('Tamam')]);
  assert.deepEqual(out.map((s) => s.text), ['Evet', 'Evet', 'Tamam']);
});

test('sanitizePrompt flattens control chars and caps length', () => {
  assert.equal(C.sanitizePrompt('a\n\tb\u0000  c '), 'a b c');
  assert.equal(C.sanitizePrompt(null), '');
  assert.equal(C.sanitizePrompt('x'.repeat(5000)).length, 600);
});

test('autoWindow: first 30 s with speech from either channel; language resolution', () => {
  const sec = (n) => n * 16000 * 2;
  const loud = (s) => { const b = Buffer.alloc(sec(s)); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(i % 4 ? 8000 : -8000, i); return b; };
  const mic = Buffer.alloc(sec(60)); // silent mic
  const system = Buffer.concat([Buffer.alloc(sec(20)), loud(5), Buffer.alloc(sec(35))]);
  const w = C.autoWindow([{ ch: 'mic', pcm: mic }, { ch: 'system', pcm: system }]);
  assert.equal(w.ch, 'system'); assert.ok(w.startSec >= 19 && w.startSec <= 20); assert.ok(w.endSec - w.startSec <= 30);
  assert.equal(C.autoWindow([{ ch: 'mic', pcm: mic }]), null);
  const early = Buffer.concat([loud(3), Buffer.alloc(sec(10))]);
  assert.equal(C.autoWindow([{ ch: 'mic', pcm: early }, { ch: 'system', pcm: system }]).ch, 'mic');
  assert.equal(C.resolveLanguage('tr', 'english', 'en'), 'tr');
  assert.equal(C.resolveLanguage('auto', 'turkish', 'en'), 'tr');
  assert.equal(C.resolveLanguage('auto', 'german', 'tr'), 'tr');
  assert.equal(C.resolveLanguage('auto', 'german', 'en'), 'en');
  assert.ok(C.REQUEST_TIMEOUT_MS >= 15 * 60 * 1000);
});

test('language vote over windows spread across the recording', () => {
  assert.equal(C.autoWindowParts(8).length, 1);
  assert.equal(C.autoWindowParts(20).length, 2);
  assert.equal(C.autoWindowParts(90).length, 3);
  assert.equal(C.autoWindowParts(150).length, 3);
  const parts = C.autoWindowParts(3600);
  assert.equal(parts.length, 5);
  assert.deepEqual(parts[4], { startSec: 2880, endSec: 3600 });
  assert.equal(C.voteLanguage(['english', 'turkish', 'turkish', 'turkish', 'english'], 'en'), 'tr');
  assert.equal(C.voteLanguage(['english', 'turkish'], 'tr'), 'tr');
  assert.equal(C.voteLanguage([], 'en'), 'en');
  assert.equal(C.voteLanguage(['german'], 'tr'), 'tr');
});

test('meeting notes language: transcript, then detected or chosen, then the UI language', () => {
  assert.equal(C.meetingLanguage({ lang: 'tr' }, { detectedLang: 'English' }, 'en'), 'tr');
  assert.equal(C.meetingLanguage({}, { detectedLang: 'Turkish' }, 'en'), 'tr');
  assert.equal(C.meetingLanguage({}, { lang: 'auto' }, 'tr'), 'tr');
  assert.equal(C.meetingLanguage({}, { lang: 'auto' }, undefined), 'tr');
});

test('detection window byte offsets', () => {
  assert.deepEqual(C.partRange({ startSec: 720, endSec: 1440 }), { from: 720 * 32000, to: 1320 * 32000 });
  assert.deepEqual(C.partRange({ startSec: 30, endSec: 60 }), { from: 30 * 32000, to: 60 * 32000 });
  assert.deepEqual(C.windowRange(720 * 32000, { startSec: 4, endSec: 34 }), { from: 724 * 32000, to: 754 * 32000 });
  assert.equal(C.windowRange(0, { startSec: 1.00001, endSec: 2 }).from % 2, 0);
});
