// Meetings audio compression (afconvert mocked) + the ao-meet playback fallback.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AU = require('../src/meetings/audio.js');
const PL = require('../src/meetings/pipeline.js');
const IPC = require('../src/meetings/ipc.js');
const { fakeStore } = require('./meetings-fakes.cjs');

const ID = 'm-20261211-100000-ab12';
const DUR = 'estimated duration: 12.5 sec\n';

/** Fake afconvert/afinfo: encode writes a small file, decode writes a 100-byte "wav". */
function fakeRun(opts = {}) {
  const calls = [];
  const run = async (file, args) => {
    calls.push([path.basename(file), ...args]);
    if (file.endsWith('afinfo')) return opts.noDuration ? 'no info' : DUR;
    if (opts.fail) throw new Error('afconvert failed');
    const dst = args[args.length - 1];
    fs.writeFileSync(dst, Buffer.alloc(opts.empty ? 0 : args.includes('m4af') ? 10 : 100));
    return '';
  };
  return { run, calls };
}
const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-aud-')); fs.writeFileSync(path.join(d, 'mic.wav'), Buffer.alloc(1000)); fs.writeFileSync(path.join(d, 'system.wav'), Buffer.alloc(500)); return d; };

test('compressMeeting replaces each WAV with an m4a after verifying it', async () => {
  const d = mk(); const { run, calls } = fakeRun(); const lines = [];
  const r = await AU.compressMeeting(d, { run, log: (l) => lines.push(l) });
  assert.ok(r.mic.ok && r.system.ok);
  assert.ok(!fs.existsSync(path.join(d, 'mic.wav')) && fs.existsSync(path.join(d, 'mic.m4a')));
  assert.ok(!fs.existsSync(path.join(d, 'system.wav')) && fs.existsSync(path.join(d, 'system.m4a')));
  assert.ok(calls.some((c) => c[0] === 'afconvert' && c.includes('aac') && c.includes('32000')));
  assert.equal(lines.length, 2);
});

for (const [name, o] of [['failing afconvert', { fail: true }], ['empty output', { empty: true }], ['zero duration', { noDuration: true }]]) {
  test(`the WAV is kept on ${name}`, async () => {
    const d = mk(); const lines = [];
    const r = await AU.compressMeeting(d, { run: fakeRun(o).run, log: (l) => lines.push(l) });
    assert.ok(!r.mic.ok);
    assert.ok(fs.existsSync(path.join(d, 'mic.wav')) && !fs.existsSync(path.join(d, 'mic.m4a')));
    assert.deepEqual(fs.readdirSync(d).filter((f) => f.includes('.tmp')), []);
    assert.match(lines[0], /wav kept/);
  });
}

test('ensureWav returns the WAV when present, decodes the m4a otherwise, and cleans up', async () => {
  const d = mk();
  const a = await AU.ensureWav(d, 'mic', { run: fakeRun().run });
  assert.equal(a.file, path.join(d, 'mic.wav'));
  await AU.compressMeeting(d, { run: fakeRun().run });
  const { run, calls } = fakeRun();
  const b = await AU.ensureWav(d, 'mic', { run });
  assert.ok(fs.existsSync(b.file) && b.file.endsWith('mic.wav') && b.file !== path.join(d, 'mic.wav'));
  assert.deepEqual(calls[0].slice(1, 5), ['-f', 'WAVE', '-d', 'LEI16@16000']);
  b.cleanup();
  assert.ok(!fs.existsSync(b.file));
  assert.equal(await AU.ensureWav(d, 'phone', { run }), null);
});

test('migrateReady only touches ready meetings and is sequential', async () => {
  const store = fakeStore();
  const ID2 = 'm-20261211-110000-cd34';
  store.add({ id: ID, state: 'ready' }); store.add({ id: ID2, state: 'failed' });
  for (const id of [ID, ID2]) fs.writeFileSync(path.join(store.dirOf(id), 'mic.wav'), Buffer.alloc(100));
  const changed = await AU.migrateReady(store, { run: fakeRun().run });
  assert.deepEqual(changed, [ID]);
  assert.ok(fs.existsSync(path.join(store.dirOf(ID), 'mic.m4a')));
  assert.ok(fs.existsSync(path.join(store.dirOf(ID2), 'mic.wav')));
  assert.match(fs.readFileSync(path.join(store.dirOf(ID), 'pipeline.log'), 'utf8'), /audio mic/);
});

test('the pipeline compresses once the meeting is ready', async () => {
  const store = fakeStore();
  store.add({ id: ID, state: 'queued' });
  fs.writeFileSync(path.join(store.dirOf(ID), 'mic.wav'), Buffer.alloc(100));
  const reply = JSON.stringify({ type: 'result', subtype: 'success', structured_output: { title_suggestion: 'T', language: 'en', summary: 'S.', decisions: [], action_items: [], open_questions: [], topics: [] } });
  const p = PL.create({
    store, audioRun: fakeRun().run,
    stt: { async transcribe(dir) { fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ lang: 'en', segments: [{ start: 0, end: 1, speaker: 'mic', text: 'hello there everyone' }] })); } },
    runClaudeInput: async () => ({ stdout: reply }), account: () => ({}), jsonSchemaArgs: () => [], runDir: () => path.join(store.root, 'run'), settings: () => ({}), emit: () => {},
  });
  p.enqueue(ID); await p.idle();
  assert.equal(store.get(ID).state, 'ready');
  assert.ok(fs.existsSync(path.join(store.dirOf(ID), 'mic.m4a')) && !fs.existsSync(path.join(store.dirOf(ID), 'mic.wav')));
});

test('ao-meet serves the m4a with an audio/mp4 type when the WAV is gone', () => {
  const store = fakeStore(); store.add({ id: ID, state: 'ready' });
  const f = path.join(store.dirOf(ID), 'system.m4a'); fs.writeFileSync(f, Buffer.alloc(50));
  const r = IPC.resolveAudio(`ao-meet://${ID}/system`, 'bytes=10-19', store);
  assert.equal(r.status, 206); assert.equal(r.file, f); assert.equal(r.headers['Content-Type'], 'audio/mp4');
  assert.equal(IPC.resolveAudio(`ao-meet://${ID}/mic`, null, store).status, 404);
});
