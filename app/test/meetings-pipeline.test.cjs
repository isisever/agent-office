// Meetings pipeline (WP3) with fakes for store, stt and the claude runner.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const PL = require('../src/meetings/pipeline.js');
const { fakeStore } = require('./meetings-fakes.cjs');

const ID = 'm-20261211-100000-ab12';
const ID2 = 'm-20261211-110000-cd34';
const reply = JSON.stringify({ type: 'result', subtype: 'success', structured_output: { title_suggestion: 'T', language: 'tr', summary: 'Özet.', decisions: [], action_items: [], open_questions: [], topics: [] } });

function setup({ stt, run } = {}) {
  const store = fakeStore();
  const calls = { args: [], cwd: [], stt: [], max: 0, running: 0, rows: [] };
  const fakeStt = stt || { async transcribe(dir) { calls.stt.push(dir); fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ lang: 'tr', segments: [{ ch: 'mic', start: 0, end: 2, text: 'Merhaba' }] })); } };
  const p = PL.create({
    store, stt: fakeStt,
    runClaudeInput: run || (async (_a, args, input, o) => { calls.args.push(args); calls.cwd.push(o.cwd); calls.running++; calls.max = Math.max(calls.max, calls.running); await new Promise((r) => setTimeout(r, 5)); calls.running--; return { err: null, stdout: reply }; }),
    account: () => ({}), jsonSchemaArgs: (s) => ['--json-schema', JSON.stringify(s)], runDir: () => path.join(store.root, 'run', 'claude'),
    settings: () => ({ analysisModel: 'sonnet' }), emit: (r) => calls.rows.push(r.state),
  });
  return { store, p, calls };
}

test('queued -> transcribing -> analyzing -> ready, with role-wizard args and the run cwd', async () => {
  const { store, p, calls } = setup();
  store.add({ id: ID, state: 'queued' });
  p.enqueue(ID); await p.idle();
  assert.equal(store.get(ID).state, 'ready');
  assert.deepEqual([...new Set(calls.rows)], ['queued', 'transcribing', 'analyzing', 'ready']);
  const a = calls.args[0];
  assert.deepEqual(a.slice(0, 7), ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence']);
  assert.ok(a.includes('--disable-slash-commands') && a.includes('--system-prompt-file') && a.includes('--json-schema'));
  assert.equal(a[a.indexOf('--model') + 1], 'sonnet');
  assert.equal(calls.cwd[0], path.join(store.root, 'run', 'claude'));
  assert.ok(fs.existsSync(path.join(store.dirOf(ID), 'summary.md')));
  assert.equal(fs.statSync(path.join(store.dirOf(ID), 'analysis.json')).mode & 0o777, 0o600);
});

test('one meeting at a time', async () => {
  const { store, p, calls } = setup();
  store.add({ id: ID, state: 'queued' }); store.add({ id: ID2, state: 'queued' });
  p.enqueue(ID); p.enqueue(ID2); await p.idle();
  assert.equal(calls.max, 1);
  assert.equal(store.get(ID2).state, 'ready');
});

test('failures carry a reason', async () => {
  let s = setup({ stt: { async transcribe() { throw new Error('boom'); } } });
  s.store.add({ id: ID, state: 'queued' }); s.p.enqueue(ID); await s.p.idle();
  assert.deepEqual([s.store.get(ID).state, s.store.get(ID).error], ['failed', 'stt-failed']);
  s = setup({ run: async () => ({ err: Object.assign(new Error('x'), { code: 127 }), stdout: '' }) });
  s.store.add({ id: ID, state: 'queued' }); s.p.enqueue(ID); await s.p.idle();
  assert.equal(s.store.get(ID).error, 'no-claude');
  s = setup({ run: async () => ({ err: null, stdout: 'garbage' }) });
  s.store.add({ id: ID, state: 'queued' }); s.p.enqueue(ID); await s.p.idle();
  assert.equal(s.store.get(ID).error, 'failed');
});

test('a too-long transcript fails with too-long', async () => {
  const stt = { async transcribe(dir) { fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ segments: Array.from({ length: 120 }, (_, i) => ({ ch: 'mic', start: i, end: i + 1, text: 'x'.repeat(4000) })) })); } };
  const { store, p } = setup({ stt });
  store.add({ id: ID, state: 'queued' }); p.enqueue(ID); await p.idle();
  assert.equal(store.get(ID).error, 'too-long');
});

test('requeueOnStart re-queues active meetings and resumes analysis from a transcript', async () => {
  const { store, p, calls } = setup();
  store.add({ id: ID, state: 'transcribing' });
  store.add({ id: ID2, state: 'analyzing' });
  fs.writeFileSync(path.join(store.dirOf(ID2), 'transcript.json'), JSON.stringify({ segments: [{ ch: 'mic', start: 0, end: 1, text: 'Selam' }] }));
  store.add({ id: 'm-20261211-120000-ef56', state: 'ready' });
  assert.equal(p.requeueOnStart().length, 2);
  await p.idle();
  assert.equal(calls.stt.length, 1);
  assert.equal(store.get(ID2).state, 'ready');
});
