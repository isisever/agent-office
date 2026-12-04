'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createVoiceLog, ctlOpVoiceArgs } = require('../src/voice-log.js');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-')), 'link', 'voice-debug.log');
const read = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('one JSON line per step, file created 0600 under a new folder', () => {
  const f = tmp();
  const v = createVoiceLog({ file: f, now: () => new Date(0) });
  v.line('received', { project: 'p', textLen: 4 });
  v.line('typed', { key: 'p', gui: true });
  assert.deepStrictEqual(read(f).map((e) => e.step), ['received', 'typed']);
  assert.strictEqual(read(f)[0].at, '1970-01-01T00:00:00.000Z');
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
});

test('a repeated gated line for the same key is written once until another step', () => {
  const f = tmp();
  const v = createVoiceLog({ file: f });
  v.line('gated', { key: 'a', typedPending: true });
  v.line('gated', { key: 'a', typedPending: true });
  v.line('typed', { key: 'a' });
  v.line('gated', { key: 'a', typedPending: true });
  assert.deepStrictEqual(read(f).map((e) => e.step), ['gated', 'typed', 'gated']);
});

test('the guarded sink fires once and logs the route; a second settle is logged and swallowed', () => {
  const f = tmp();
  const v = createVoiceLog({ file: f });
  const got = [];
  const s = v.guardSink((p) => { got.push(p); return 'buffered'; }, { project: 'p', turn: 't1' });
  assert.strictEqual(s({ say: 'hi', text: 'hi there' }), 'buffered');
  s({ say: '', text: '' });
  assert.strictEqual(got.length, 1);
  const l = read(f);
  assert.deepStrictEqual([l[0].step, l[0].route, l[0].empty, l[0].turn], ['ctl-voice', 'buffered', false, 't1']);
  assert.strictEqual(l[1].step, 'repeat');
});

test('ctlOpVoiceArgs keeps the voice flag and sender of a voice send (the 1.2.6 drop)', () => {
  const f = tmp();
  const v = createVoiceLog({ file: f });
  let sent = null;
  const a = ctlOpVoiceArgs({ voice: true, voiceSay: (p) => { sent = p; return 'live'; }, vturn: 'u1', project: 'p', text: 'abc' }, v);
  assert.strictEqual(a.voice, true);
  assert.strictEqual(typeof a.voiceSay, 'function');
  a.voiceSay({ say: 'ok', text: 'ok' });
  assert.deepStrictEqual(sent, { say: 'ok', text: 'ok' });
  assert.deepStrictEqual(read(f).map((e) => e.step), ['received', 'ctl-voice']);
  assert.deepStrictEqual(ctlOpVoiceArgs({ text: 'x' }, v), {});
  assert.deepStrictEqual(ctlOpVoiceArgs({ voice: true }, v), {});
});

test('link-host forwards voice, voiceSay and vturn from the ctl-op event to ctlOp', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'link-host.js'), 'utf8');
  const l = src.split('\n').find((x) => x.includes("link.on('ctl-op'"));
  assert.match(l, /reply, voice, voiceSay, vturn \}/);
  assert.match(l, /\.\.\.va \}\)/);
});

test('a logging failure never throws into the voice path', () => {
  const v = createVoiceLog({ file: '/dev/null/x/voice.log' });
  const orig = console.error; console.error = () => {};
  try { assert.doesNotThrow(() => v.line('typed', { key: 'a' })); } finally { console.error = orig; }
});

const { withVoiceSettle } = require('../src/voice-log.js');
const EMPTY = { say: '', text: '' };
const setup = () => {
  const f = tmp();
  const v = createVoiceLog({ file: f });
  const got = [];
  const sink = v.guardSink((p) => { got.push(p); return 'live'; }, { project: 'p' });
  const refuse = (s, why) => { v.line('refused', { why }); s(EMPTY); };
  return { f, got, ev: { text: 'hi', voice: true, voiceSay: sink }, refuse };
};
const terminal = (f) => read(f).filter((e) => e.step === 'ctl-voice').length;

test('an early return (stale, unknown-project) of a voice send sends exactly one empty ctl-voice and logs the reason', () => {
  for (const why of ['stale', 'unknown-project', 'engine', 'bad-attachment']) {
    const s = setup();
    assert.strictEqual(withVoiceSettle(s.ev, () => why, s.refuse), why);
    assert.deepStrictEqual(s.got, [EMPTY]);
    assert.strictEqual(terminal(s.f), 1);
    assert.strictEqual(read(s.f).find((e) => e.step === 'refused').why, why);
  }
});

test('a throw and a rejected promise settle once; ok and queued leave the turn to its reply', async () => {
  let s = setup();
  assert.throws(() => withVoiceSettle(s.ev, () => { throw new Error('x'); }, s.refuse));
  assert.strictEqual(s.got.length, 1);
  s = setup();
  await assert.rejects(withVoiceSettle(s.ev, () => Promise.reject(new Error('x')), s.refuse));
  assert.strictEqual(s.got.length, 1);
  s = setup();
  assert.strictEqual(await withVoiceSettle(s.ev, () => Promise.resolve('failed'), s.refuse), 'failed');
  assert.strictEqual(s.got.length, 1);
  for (const r of ['ok', 'queued']) { s = setup(); withVoiceSettle(s.ev, () => r, s.refuse); assert.strictEqual(s.got.length, 0); }
});

test('an op that already settled through its sink (desk start, a queue refusal) is not settled twice', () => {
  const s = setup();
  withVoiceSettle(s.ev, (arg) => { s.refuse(arg.voiceSay, 'member-desk-start'); return 'ok'; }, s.refuse);
  withVoiceSettle(s.ev, (arg) => { arg.voiceSay(EMPTY); return 'busy'; }, s.refuse);
  assert.strictEqual(terminal(s.f), 1);
  assert.strictEqual(s.got.length, 1);
  const plain = withVoiceSettle({ text: 'x' }, () => 'stale', () => { throw new Error('no refuse for a non-voice send'); });
  assert.strictEqual(plain, 'stale');
});

test('a real file is written for every voice step and for a send without the voice flag (no log must mean no send arrived)', () => {
  const os = require('os'); const fs = require('fs'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-'));
  const file = path.join(dir, 'link', 'voice-debug.log');
  const v = createVoiceLog({ file: () => file });
  ctlOpVoiceArgs({ text: 'plain' , project: 'p' }, v);
  ctlOpVoiceArgs({ voice: true, voiceSay: () => 'live', project: 'p', text: 'abc' }, v);
  v.line('term-start', { key: 'p', instruction: true });
  const steps = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).step);
  assert.deepStrictEqual(steps, ['received', 'received', 'term-start']);
  assert.strictEqual((fs.statSync(file).mode & 0o777), 0o600);
});

test('main.js logs the terminal voice path and types the one-line hint there', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /VOICE_LOG\.line\('term-start'/);
  assert.match(src, /withTermInstruction\(body\)/);
});
