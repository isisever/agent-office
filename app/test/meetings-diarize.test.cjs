// Diarization: overlap mapping, speaker numbering, the non-fatal pipeline step and the package native-module gate.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const DZ = require('../src/meetings/diarize.js');
const PL = require('../src/meetings/pipeline.js');
const AC = require('../src/meetings/analysis-core.js');
const { missingNative } = require('../scripts/after-pack.cjs');
const { fakeStore } = require('./meetings-fakes.cjs');

const ID = 'm-20261211-100000-ab12';
const seg = (ch, start, end, text = 'x') => ({ ch, start, end, text });

test('assignSpeakers: max overlap on system segments only, stale spk removed', () => {
  const turns = [{ start: 0, end: 4, spk: 2 }, { start: 4, end: 10, spk: 1 }];
  const t = { lang: 'tr', segments: [seg('system', 0, 5), seg('system', 3, 9), seg('mic', 0, 10), seg('system', 20, 22), { ...seg('system', 4, 6), spk: 9 }] };
  const out = DZ.assignSpeakers(t, turns);
  assert.deepEqual(out.segments.map((s) => s.spk), [2, 1, undefined, undefined, 1]);
  assert.equal(out.lang, 'tr');
  assert.equal(t.segments[4].spk, 9, 'the input is not changed');
});

test('normalizeTurns: ids ordered by talk time, tiny clusters merged only in auto mode', () => {
  const raw = [{ start: 0, end: 50, speaker: 7 }, { start: 50, end: 90, speaker: 3 }, { start: 90, end: 92, speaker: 5 }, { start: 100, end: 110, speaker: 7 }];
  assert.deepEqual([...new Set(DZ.normalizeTurns(raw, { merge: false }).map((t) => t.spk))].sort(), [1, 2, 3]);
  const auto = DZ.normalizeTurns(raw, { merge: true });
  assert.deepEqual([...new Set(auto.map((t) => t.spk))].sort(), [1, 2]);
  assert.equal(auto[0].spk, 1);
});

test('cleanCount: blank/invalid = auto', () => {
  assert.equal(DZ.cleanCount(''), null); assert.equal(DZ.cleanCount(0), null); assert.equal(DZ.cleanCount(99), null);
  assert.equal(DZ.cleanCount('3'), 3);
});

function setup(diarize) {
  const store = fakeStore();
  const p = PL.create({
    store, diarize,
    stt: { async transcribe(dir) { fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ lang: 'tr', segments: [seg('mic', 0, 2, 'Merhaba'), seg('system', 3, 6, 'Selam')] })); } },
    runClaudeInput: async (_a, _args, input) => { setup.input = input; return { stdout: JSON.stringify({ type: 'result', subtype: 'success', structured_output: { title_suggestion: 'T', language: 'tr', summary: 'Ozet.', decisions: [], action_items: [], open_questions: [], topics: [] } }) }; },
    account: () => ({}), jsonSchemaArgs: () => [], runDir: () => path.join(store.root, 'run'), settings: () => ({ analysisModel: 'sonnet' }), emit: () => {},
  });
  return { store, p };
}

test('pipeline writes spk, passes speaker labels to the analysis and keeps names', async () => {
  const { store, p } = setup({ run: async () => [{ start: 2, end: 7, spk: 2 }] });
  store.add({ id: ID, state: 'queued', speakerNames: { 2: 'Ayse' } });
  p.enqueue(ID); await p.idle();
  assert.equal(store.get(ID).state, 'ready');
  const t = JSON.parse(fs.readFileSync(path.join(store.dirOf(ID), 'transcript.json'), 'utf8'));
  assert.equal(t.segments[1].spk, 2);
  assert.match(setup.input, /Ayse: Selam/);
});

for (const [name, diarize] of [['throws', { run: async () => { throw new Error('boom'); } }], ['returns null (no models)', { run: async () => null }], ['is absent', undefined]]) {
  test(`non-fatal: diarization that ${name} is skipped, the meeting still becomes ready without spk`, async () => {
    const { store, p } = setup(diarize);
    store.add({ id: ID, state: 'queued' });
    p.enqueue(ID); await p.idle();
    assert.equal(store.get(ID).state, 'ready');
    const t = JSON.parse(fs.readFileSync(path.join(store.dirOf(ID), 'transcript.json'), 'utf8'));
    assert.ok(t.segments.every((s) => s.spk === undefined));
    assert.match(setup.input, /Diğerleri: Selam/);
  });
}

test('rerun from diarize reuses the transcript and uses the new count', async () => {
  let asked;
  const { store, p } = setup({ run: async (_d, o) => { asked = o.numSpeakers; return [{ start: 0, end: 9, spk: 1 }]; } });
  store.add({ id: ID, state: 'queued' });
  p.enqueue(ID); await p.idle();
  store.update(ID, { speakerCount: 4 });
  p.enqueue(ID, { from: 'diarize' }); await p.idle();
  assert.equal(asked, 4);
  assert.equal(store.get(ID).state, 'ready');
});

test('the analysis prompt mentions the voice clustering caveat only when speakers exist', () => {
  const t = { segments: [{ ch: 'system', spk: 1, start: 0, end: 1, text: 'a' }, { ch: 'system', spk: 2, start: 1, end: 2, text: 'b' }] };
  assert.match(AC.systemPrompt({ lang: 'en', speakers: AC.speakersOf({ speakerNames: { 1: 'Bob' } }), transcript: t }), /"Bob", "Speaker 2"/);
  assert.doesNotMatch(AC.systemPrompt({ lang: 'en', speakers: {}, transcript: { segments: [] } }), /voice clustering/);
});

test('package gate: a missing sherpa native module fails, a complete one passes', () => {
  const ok = ['/node_modules/sherpa-onnx-darwin-x64/sherpa-onnx.node', '/node_modules/sherpa-onnx-darwin-x64/libonnxruntime.1.23.2.dylib'];
  assert.deepEqual(missingNative({ unpacked: ok, platform: 'darwin', arch: 'x64' }), []);
  assert.equal(missingNative({ unpacked: ok, platform: 'darwin', arch: 'arm64' }).length, 2);
  assert.equal(missingNative({ unpacked: [], platform: 'win32', arch: 'x64' })[0].includes('sherpa-onnx-win-x64'), true);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(pkg.build.asarUnpack.includes('node_modules/sherpa-onnx-*/**'));
});

test('a hung diarization worker is killed on the timeout and the run rejects (the pipeline treats that as non-fatal)', async () => {
  const { EventEmitter } = require('node:events'); const os = require('node:os');
  let killed = false; const child = Object.assign(new EventEmitter(), { stderr: null, send() {}, kill() { killed = true; setImmediate(() => child.emit('exit', null)); } });
  const modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-dzm-'));
  for (const m of Object.values(DZ.MODELS)) fs.closeSync(fs.openSync(path.join(modelsDir, m.file), 'w')), fs.truncateSync(path.join(modelsDir, m.file), m.size);
  const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-dz-')), 'x.wav'); fs.writeFileSync(wav, Buffer.alloc(100));
  const d = DZ.createDiarizer({ userData: os.tmpdir(), deps: { modelsDir, fork: () => child, timeoutMs: 30, ensureWav: async () => ({ file: wav, cleanup() {} }) } });
  await assert.rejects(d.run(os.tmpdir()), /timed out/);
  assert.ok(killed);
});
test('worker timeout scales with audio duration (10 min floor, 1.5x)', () => {
  const Dz = require('../src/meetings/diarize.js'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-dz-')), 'a.wav');
  fs.writeFileSync(f, Buffer.alloc(44 + 32000 * 60)); assert.equal(Dz.workerTimeoutMs(f), 600000);
  fs.writeFileSync(f, Buffer.alloc(44 + 32000 * 3600)); assert.equal(Dz.workerTimeoutMs(f), 5400000);
  assert.equal(Dz.workerTimeoutMs(f, 25), 25);
});
