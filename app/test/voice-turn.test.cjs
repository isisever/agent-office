'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { refuse, EMPTY } = require('../src/voice-turn.js');
const { createTurnQueue } = require('../src/voice-say.js');

test('a phone voice turn carries its sink through the one FIFO queue and settles exactly once', () => {
  const q = createTurnQueue(); const sink = () => {};
  q.push('c1', true, sink);
  const t = q.settleTurn('c1', { type: 'result', result: 'Done.' });
  assert.equal(t.sink, sink);
  assert.equal(t.payload.say, 'Done.');
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'again' }), null);
});

test('an error result and an abort settle with an error payload for the sink (main maps it to the empty reply)', () => {
  const q = createTurnQueue(); const sink = () => {};
  q.push('c1', true, sink);
  const t = q.settleTurn('c1', { type: 'result', is_error: true, result: 'boom' });
  assert.equal(t.payload.error, true); assert.equal(t.sink, sink);
  q.push('c1', true, sink); q.push('c1', false); q.push('c1', true, null);
  const a = q.abortTurns('c1');
  assert.equal(a.length, 2); assert.equal(a[0].sink, sink); assert.equal(a[1].sink, null);
  assert.deepEqual(q.abortTurns('c1'), []);
});

test('turns settle in order: a typed turn between two phone turns does not steal a reply', () => {
  const q = createTurnQueue(); const s1 = () => {}; const s2 = () => {};
  q.push('c1', true, s1); q.push('c1', false); q.push('c1', true, s2);
  assert.equal(q.settleTurn('c1', { result: 'a' }).sink, s1);
  assert.equal(q.settleTurn('c1', { result: 'b' }), null);
  assert.equal(q.settleTurn('c1', { result: 'c' }).sink, s2);
});

test('a refused turn tells its sink at once; a throwing sink is contained', () => {
  const got = [];
  refuse((p) => got.push(p)); refuse(undefined);
  assert.deepEqual(got, [EMPTY]);
  assert.doesNotThrow(() => refuse(() => { throw new Error('closed'); }));
});

test('main.js has one settle path: the queue settle and abort feed dispatchVoiceReply, which owns the phone sink', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /function dispatchVoiceReply\(t\) \{\n {2}if \(t\.sink\)/);
  assert.match(src, /dispatchVoiceReplies\(voiceTurns\.abortTurns\(pid, \{ late: true \}\)\)/);
  assert.match(src, /(?:VOICE_TURN\.refuse|voiceRefuse)\(opts\.voiceSay(?:, '[^']*')?\); {3}\/\/ v3\.215 a terminal tab/);
  assert.match(src, /(?:VOICE_TURN\.refuse|voiceRefuse)\(meta\?\.voiceSay(?:, '[^']*')?\); {3}\/\/ v3\.215 a dropped voice turn/);
  assert.doesNotMatch(src, /VOICE_TURNS/);
});
