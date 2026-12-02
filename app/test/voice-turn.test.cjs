'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createVoiceTurns, EMPTY } = require('../src/voice-turn.js');

const payloadFor = (id, text) => ({ chatId: id, say: text, text });

test('a good result is spoken through the sink exactly once', () => {
  const t = createVoiceTurns(); const got = [];
  t.begin('c1', (p) => got.push(p));
  const r = t.finish('c1', { type: 'result', result: 'Done.' }, payloadFor);
  assert.equal(r.routed, true);
  assert.deepEqual(got, [{ chatId: 'c1', say: 'Done.', text: 'Done.' }]);
  assert.equal(t.finish('c1', { type: 'result', result: 'again' }, payloadFor), null);
  assert.equal(got.length, 1);
});

test('an error result settles an empty reply (the phone must not wait)', () => {
  const t = createVoiceTurns(); const got = [];
  t.begin('c1', (p) => got.push(p));
  t.finish('c1', { type: 'result', is_error: true, result: 'boom' }, payloadFor);
  assert.deepEqual(got, [EMPTY]);
});

test('a stop, an exit or a typed message (abort) settles empty once', () => {
  const t = createVoiceTurns(); const got = [];
  t.begin('c1', (p) => got.push(p));
  assert.equal(t.abort('c1'), true);
  assert.equal(t.abort('c1'), false);
  assert.deepEqual(got, [EMPTY]);
  assert.equal(t.has('c1'), false);
});

test('a new voice turn settles the earlier one empty; the reply goes to the new sink only', () => {
  const t = createVoiceTurns(); const a = []; const b = [];
  t.begin('c1', (p) => a.push(p));
  t.begin('c1', (p) => b.push(p));
  t.finish('c1', { type: 'result', result: 'Hi' }, payloadFor);
  assert.deepEqual(a, [EMPTY]);
  assert.equal(b.length, 1);
  assert.equal(b[0].say, 'Hi');
});

test('a sinkless turn (the desktop conversation) is reported unrouted; a refused turn tells its sink at once', () => {
  const t = createVoiceTurns();
  t.begin('c1', undefined);
  assert.equal(t.finish('c1', { type: 'result', result: 'x' }, payloadFor).routed, false);
  const got = [];
  t.refuse((p) => got.push(p));
  t.refuse(undefined);
  assert.deepEqual(got, [EMPTY]);
});

test('a throwing sink does not break the turn', () => {
  const t = createVoiceTurns();
  t.begin('c1', () => { throw new Error('closed'); });
  assert.doesNotThrow(() => t.abort('c1'));
});

test('main.js settles the phone voice turn on error, stop, exit, non-GUI chats and dropped queue entries', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /VOICE_TURNS\.finish\(id, m, VOICE_SAY\.replyPayload\)/);
  assert.match(src, /function ctlStop\(r, id\) \{\n {2}VOICE_TURNS\.abort\(id\)/);
  assert.match(src, /VOICE_TURNS\.abort\(id\); {3}\/\/ v3\.215 the session ended mid voice turn/);
  assert.match(src, /if \(opts && opts\.voice === true\) VOICE_TURNS\.refuse\(opts\.voiceSay\); {3}\/\/ v3\.215 a terminal tab/);
  assert.match(src, /VOICE_TURNS\.refuse\(meta\?\.voiceSay\); {3}\/\/ v3\.215 a dropped voice turn/);
  assert.match(src, /VOICE_TURNS\.begin\(id, opts\.voiceSay\)/);
});
