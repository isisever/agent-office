// Meetings round-3 fixes: phone link filtering, exclusion reset timing, Q&A cutoff, atomic re-diarize, segment guard.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const IPC = require('../src/meetings/ipc.js');
const PL = require('../src/meetings/pipeline.js');
const LINK = require('../src/meetings/ipc-link.js');
const { fakeStore } = require('./meetings-fakes.cjs');

const ID = 'm-20261211-100000-ab12';
const segs = () => [
  { ch: 'mic', start: 1, end: 3, text: 'Hello team.' },
  { ch: 'system', start: 5, end: 8, text: 'Narrator.', spk: 1 },
  { ch: 'system', start: 10, end: 12, text: 'Person A.', spk: 2 },
  { ch: 'system', start: 14, end: 16, text: 'Person B.', spk: 3, spkManual: 2 },
  { ch: 'system', start: 18, end: 19, text: 'Removed one.', spk: 2, spkManual: -1 },
];
const analysisJson = JSON.stringify({ summary: 'Old summary.' });

function ipcSetup(extra = {}) {
  const store = fakeStore();
  const handlers = {};
  const main = { id: 'main' };
  IPC.register({
    app: { getPath: () => store.root }, ipcMain: { handle: (c, f) => { handlers[c] = f; } }, send() {}, fromWin: (e) => e === main,
    getState: () => ({ meetings: {} }), commit() {}, runClaudeInput: async () => ({ err: null, stdout: '' }), A: { accountOf: () => ({}) },
    OS: { jsonSchemaArgs: () => [] }, hqDispatch: async () => ({}), ...extra, store, stt: { transcribe: async () => {} }, captureHost: null, protocol: null,
  });
  store.add({ id: ID, state: 'ready', title: 'Weekly', createdAt: Date.UTC(2026, 11, 11) });
  const dir = store.dirOf(ID);
  fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ lang: 'en', segments: segs() }));
  return { store, dir, call: (c, ...a) => handlers[c](main, ...a) };
}

test('item 2: the phone link drops removed/excluded segments, sends the effective speaker and withholds a stale analysis', () => {
  const s = ipcSetup();
  fs.writeFileSync(path.join(s.dir, 'analysis.json'), analysisJson);
  s.store.update(ID, { excludedSpeakers: [1], analysisStale: false });
  const link = LINK.register({ store: s.store });
  const tr = link.dep.readPart(ID, 'transcript');
  assert.deepEqual(tr.segments.map((x) => x.text), ['Hello team.', 'Person A.', 'Person B.']);
  assert.equal(tr.segments[2].spk, 2);
  assert.ok(tr.segments.every((x) => !('spkManual' in x)));
  assert.deepEqual(link.dep.readPart(ID, 'analysis'), { summary: 'Old summary.' });
  s.store.update(ID, { analysisStale: true });
  assert.equal(link.dep.readPart(ID, 'analysis'), null);
});

test('item 3: a failed STT keeps the exclusions; a fresh transcript clears them', async () => {
  const store = fakeStore();
  let fail = true;
  const p = PL.create({
    store, stt: { async transcribe(dir) { if (fail) throw new Error('boom'); fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ lang: 'en', segments: [{ ch: 'mic', start: 0, end: 1, text: 'Hi' }] })); } },
    runClaudeInput: async () => ({ err: null, stdout: JSON.stringify({ type: 'result', subtype: 'success', structured_output: { title_suggestion: 'T', language: 'en', summary: 'S', decisions: [], action_items: [], open_questions: [], topics: [] } }) }),
    account: () => ({}), jsonSchemaArgs: () => [], runDir: () => path.join(store.root, 'run'), settings: () => ({ analysisModel: 'sonnet' }), emit() {},
  });
  store.add({ id: ID, state: 'queued', excludedSpeakers: [1] });
  p.enqueue(ID); await p.idle();
  assert.equal(store.get(ID).state, 'failed');
  assert.deepEqual(store.get(ID).excludedSpeakers, [1]);
  fail = false;
  p.enqueue(ID); await p.idle();
  assert.deepEqual(store.get(ID).excludedSpeakers, []);
});

test('item 3: retranscribe no longer clears the exclusions at enqueue time', async () => {
  const s = ipcSetup();
  s.store.update(ID, { excludedSpeakers: [1] });
  s.call('meetings:retranscribe', ID);   // checked before the pipeline reaches a fresh transcript
  assert.deepEqual(s.store.get(ID).excludedSpeakers, [1]);
});

test('item 4: Q&A older than the last speaker change is not fed back after Re-analyze', async () => {
  let input = '';
  const s = ipcSetup({ runClaudeInput: async (_a, _args, inp) => { input = inp; return { err: null, stdout: '' }; } });
  fs.writeFileSync(path.join(s.dir, 'qa.jsonl'), `${JSON.stringify({ q: 'OLDQUESTION', a: 'x', at: 1000 })}\n`);
  await s.call('meetings:setExcludedSpeakers', ID, [1]);
  s.store.update(ID, { analysisStale: false });   // as after Re-analyze
  fs.appendFileSync(path.join(s.dir, 'qa.jsonl'), `${JSON.stringify({ q: 'NEWQUESTION', a: 'y', at: Date.now() + 10 })}\n`);
  await s.call('meetings:ask', ID, 'next?');
  assert.ok(!input.includes('OLDQUESTION'));
  assert.ok(input.includes('NEWQUESTION'));
});

test('item 5: a failed transcript write leaves picks and exclusions untouched', async () => {
  if (process.getuid && process.getuid() === 0) return;
  const store = fakeStore();
  const p = PL.create({
    store, stt: { async transcribe() {} }, diarize: { run: async (dir) => { fs.chmodSync(dir, 0o500); return [{ start: 0, end: 20, spk: 1 }]; } },
    runClaudeInput: async () => ({ err: null, stdout: '' }), account: () => ({}), jsonSchemaArgs: () => [], runDir: () => path.join(store.root, 'run'),
    settings: () => ({ analysisModel: 'sonnet' }), emit() {},
  });
  store.add({ id: ID, state: 'ready', excludedSpeakers: [1] });
  const dir = store.dirOf(ID);
  const file = path.join(dir, 'transcript.json');
  fs.writeFileSync(file, JSON.stringify({ lang: 'en', segments: segs() }));
  p.enqueue(ID, { from: 'diarize', resetPicks: true }); await p.idle();
  fs.chmodSync(dir, 0o700);
  assert.deepEqual(store.get(ID).excludedSpeakers, [1]);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).segments[3].spkManual, 2);
});

test('item 7: setSegmentSpeaker rejects non-system segments', async () => {
  const s = ipcSetup();
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 0, 2, 1)).ok, false);
  assert.equal((await s.call('meetings:setSegmentSpeaker', ID, 2, 3, 10)).ok, true);
});
