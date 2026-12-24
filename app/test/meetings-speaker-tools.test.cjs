// Meetings speaker corrections: exclude a speaker, reassign a segment, merge speakers, re-diarize count, stale flag.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const IPC = require('../src/meetings/ipc.js');
const AC = require('../src/meetings/analysis-core.js');
const DZ = require('../src/meetings/diarize.js');
const { fakeStore } = require('./meetings-fakes.cjs');

const ID = 'm-20261211-100000-ab12';
const segs = () => [
  { id: 1, ch: 'mic', start: 1, end: 3, text: 'Hello team.' },
  { id: 2, ch: 'system', start: 5, end: 8, text: 'Video narrator talking.', spk: 1 },
  { id: 3, ch: 'system', start: 10, end: 12, text: 'Real person A.', spk: 2 },
  { id: 4, ch: 'system', start: 14, end: 16, text: 'Real person B.', spk: 3 },
];

function setup(extra = {}) {
  const store = fakeStore();
  const handlers = {};
  const main = { id: 'main' };
  const deps = {
    app: { getPath: () => store.root }, ipcMain: { handle: (c, f) => { handlers[c] = f; } },
    send() {}, fromWin: (e) => e === main, getState: () => ({ meetings: {} }), commit() {},
    runClaudeInput: async () => ({ err: null, stdout: '' }), A: { accountOf: () => ({}) }, OS: { jsonSchemaArgs: () => [] },
    hqDispatch: async () => ({}), ...extra, store, stt: { transcribe: async () => {} }, captureHost: null, protocol: null,
  };
  IPC.register(deps);
  store.add({ id: ID, state: 'ready', title: 'Weekly', createdAt: Date.UTC(2026, 11, 11) });
  const file = path.join(store.dirOf(ID), 'transcript.json');
  fs.writeFileSync(file, JSON.stringify({ lang: 'en', segments: segs() }));
  return { store, file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')), call: (c, ...a) => handlers[c](main, ...a) };
}

test('excluded speakers are left out of the analysis input, the prompt, Q&A and the export', () => {
  const transcript = { segments: segs() };
  const meta = { excludedSpeakers: [1] };
  const text = AC.transcriptText(transcript, AC.speakersOf(meta));
  assert.ok(!/Video narrator/.test(text));
  assert.match(text, /Real person A/);
  const prompt = AC.systemPrompt({ lang: 'en', speakers: AC.speakersOf(meta), transcript });
  assert.ok(!/"Speaker 1"/.test(prompt));
  assert.match(prompt, /"Speaker 2"/);
  assert.ok(!/Video narrator/.test(AC.exportMarkdown({ meta, analysis: null, transcript })));
  assert.ok(!/Video narrator/.test(AC.qaInput(transcript, AC.speakersOf(meta), [], 'q', 'en')));
});

test('spkManual wins over spk and -1 removes only that segment', () => {
  const transcript = { segments: segs() };
  transcript.segments[2].spkManual = 3;
  transcript.segments[3].spkManual = -1;
  const text = AC.transcriptText(transcript, AC.speakersOf({}));
  assert.match(text, /Speaker 3: Real person A/);
  assert.ok(!/Real person B/.test(text));
  assert.match(text, /Speaker 1: Video narrator/);
});

test('setExcludedSpeakers stores a clean list, marks the summary stale and is reversible', async () => {
  const s = setup();
  assert.deepEqual((await s.call('meetings:setExcludedSpeakers', ID, [3, 1, 1, 'x', 99, -2])).excludedSpeakers, [1, 3]);
  assert.equal(s.store.get(ID).analysisStale, true);
  await s.call('meetings:setExcludedSpeakers', ID, []);
  assert.deepEqual(s.store.get(ID).excludedSpeakers, []);
  assert.equal(s.read().segments.length, 4, 'transcript data is never deleted');
  assert.equal((await s.call('meetings:setExcludedSpeakers', ID, 'bad')).ok, false);
});

test('setSegmentSpeaker validates, persists spkManual and can reset it', async () => {
  const s = setup();
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 2, 3, 10)).ok, true);
  assert.equal(s.read().segments[2].spkManual, 3);
  assert.equal(s.read().segments[2].spk, 2, 'the diarized spk is kept');
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 3, -1, 14)).ok, true);
  assert.equal(s.read().segments[3].spkManual, -1);
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 2, null, 10)).ok, true);
  assert.equal('spkManual' in s.read().segments[2], false);
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 99, 1, 0)).ok, false);
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 2, 0, 10)).ok, false);
  assert.equal(s.store.get(ID).analysisStale, true);
});

test('mergeSpeakers moves every segment of X to Y', async () => {
  const s = setup();
  assert.deepEqual(await s.call('meetings:mergeSpeakers', ID, 3, 2), { ok: true, changed: 1 });
  assert.equal(AC.effSpk(s.read().segments[3]), 2);
  assert.equal((await s.call('meetings:mergeSpeakers', ID, 2, 2)).ok, false);
});

test('rediarize stores the speaker count (Auto = none) and resets the excluded set', async () => {
  const s = setup({ diarize: { run: async () => [{ start: 0, end: 20, spk: 1 }] } });
  await s.call('meetings:setExcludedSpeakers', ID, [1]);
  await s.call('meetings:rediarize', ID, 4);
  await settle(s);
  assert.equal(s.store.get(ID).speakerCount, 4);
  assert.deepEqual(s.store.get(ID).excludedSpeakers, []);
  assert.equal(DZ.cleanCount(0), null);
});

test('edits are refused while the meeting is being processed', async () => {
  const s = setup();
  s.store.update(ID, { state: 'recording' });
  assert.equal((await s.call('meetings:setExcludedSpeakers', ID, [1])).ok, false);
  assert.equal((await s.call('meetings:mergeSpeakers', ID, 3, 2)).ok, false);
});

const settle = async (s) => { for (let i = 0; i < 100 && ['queued', 'diarizing', 'analyzing'].includes(s.store.get(ID).state); i++) await new Promise((r) => setTimeout(r, 20)); };

test('rediarize clears speaker choices (spkManual > 0, excluded) but keeps removed segments', async () => {
  const s = setup({ diarize: { run: async () => [{ start: 0, end: 20, spk: 1 }] } });
  await s.call('meetings:setSegmentSpeaker', ID, 2, 3, 10);
  await s.call('meetings:setSegmentSpeaker', ID, 3, -1, 14);
  await s.call('meetings:setExcludedSpeakers', ID, [1]);
  await s.call('meetings:rediarize', ID, 2);
  await settle(s);
  const tr = s.read().segments;
  assert.equal('spkManual' in tr[2], false, 'a speaker pick does not survive renumbering');
  assert.equal(tr[3].spkManual, -1, 'a removed segment stays removed');
  assert.deepEqual(s.store.get(ID).excludedSpeakers, []);
  assert.equal(s.store.get(ID).analysisStale, true);
});

test('retranscribe clears excluded speakers and speaker picks and marks the summary stale', async () => {
  const s = setup();
  await s.call('meetings:setExcludedSpeakers', ID, [1]);
  await s.call('meetings:setSegmentSpeaker', ID, 2, 3, 10);
  s.store.update(ID, { analysisStale: false });
  assert.equal((await s.call('meetings:retranscribe', ID)).ok, true);
  const m = s.store.get(ID);
  assert.deepEqual(m.excludedSpeakers, []);
  assert.equal(m.analysisStale === true || m.state !== 'ready', true);
});

test('stale summary: export ignores the old analysis, Q&A drops history, sendItem is refused', async () => {
  const s = setup();
  const dir = s.store.dirOf(ID);
  fs.writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify({ summary: 'OLD SUMMARY about the narrator', actionItems: [{ id: 'a1', text: 'x' }] }));
  await s.call('meetings:setExcludedSpeakers', ID, [1]);
  const m = s.store.get(ID);
  assert.equal(m.analysisStale, true);
  const md = AC.exportMarkdown({ meta: m, analysis: null, transcript: s.read() });
  assert.equal(md.includes('OLD SUMMARY'), false);
  assert.equal(md.includes('Video narrator'), false);
  const r = await s.call('meetings:sendItem', ID, 'a1', 'proj');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'stale');
});

test('edits report busy and reject a segment whose start time does not match', async () => {
  const s = setup();
  assert.deepEqual(await s.call('meetings:setSegmentSpeaker', ID, 2, 3, 999), { ok: false, error: 'mismatch' });
  assert.equal('spkManual' in s.read().segments[2], false);
  s.store.update(ID, { state: 'recording' });
  assert.equal((await s.call('meetings:setExcludedSpeakers', ID, [1])).error, 'busy');
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 2, 3, 10)).error, 'busy');
  assert.equal((await s.call('meetings:mergeSpeakers', ID, 3, 2)).error, 'busy');
});

test('rediarize keeps picks when diarization yields nothing, clears them when it succeeds', async () => {
  const skipped = setup({ diarize: { run: async () => null } });
  await skipped.call('meetings:setSegmentSpeaker', ID, 2, 3, 10);
  await skipped.call('meetings:setExcludedSpeakers', ID, [1]);
  assert.equal((await skipped.call('meetings:rediarize', ID, 2)).ok, true);
  await settle(skipped);
  assert.equal(skipped.read().segments[2].spkManual, 3, 'a skipped run keeps manual picks');
  assert.deepEqual(skipped.store.get(ID).excludedSpeakers, [1]);
  const done = setup({ diarize: { run: async () => [{ start: 0, end: 20, spk: 1 }] } });
  await done.call('meetings:setSegmentSpeaker', ID, 2, 3, 10);
  await done.call('meetings:setExcludedSpeakers', ID, [1]);
  await done.call('meetings:rediarize', ID, 2);
  await settle(done);
  assert.equal('spkManual' in done.read().segments[2], false);
  assert.deepEqual(done.store.get(ID).excludedSpeakers, []);
});

test('preload forwards every argument of the speaker-tool methods', async () => {
  const calls = [];
  let api;
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req, ...r) {
    if (req === 'electron') return { contextBridge: { exposeInMainWorld: (n, o) => { api = o; } }, ipcRenderer: { invoke: (...a) => { calls.push(a); return Promise.resolve({ ok: true }); }, on() {}, removeListener() {}, send() {} }, webUtils: {} };
    return orig.call(this, req, ...r);
  };
  try { delete require.cache[require.resolve('../preload.js')]; require('../preload.js'); } finally { Module._load = orig; }
  const m = api.meetings;
  await m.setSegmentSpeaker('id', 2, 3, 10);
  await m.setExcludedSpeakers('id', [1]);
  await m.mergeSpeakers('id', 3, 2);
  await m.rediarize('id', 4);
  assert.deepEqual(calls, [['meetings:setSegmentSpeaker', 'id', 2, 3, 10], ['meetings:setExcludedSpeakers', 'id', [1]], ['meetings:mergeSpeakers', 'id', 3, 2], ['meetings:rediarize', 'id', 4]]);
});

test('retranscribe with a picked language stores it on the meeting', async () => {
  const s = setup();
  assert.equal((await s.call('meetings:retranscribe', ID, 'tr')).ok, true);
  assert.equal(s.store.get(ID).lang, 'tr');
});

test('retranscribe with auto returns the meeting to language detection', async () => {
  const s = setup();
  s.store.update(ID, { lang: 'en' });
  assert.equal((await s.call('meetings:retranscribe', ID, 'auto')).ok, true);
  assert.equal(s.store.get(ID).lang, 'auto');
});
