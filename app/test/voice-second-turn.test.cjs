// Regression: a background-agent turn ends with its own `result` that no voice message caused; it must not eat the voice turn.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createTurnQueue } = require('../src/voice-say.js');

test('an unprompted say-less result is held, the real <say> reply still settles the voice turn', () => {
  const q = createTurnQueue();
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { result: 'Background agent finished.' }), null);
  assert.strictEqual(q.isHeld('c1'), true);
  const t = q.settleTurn('c1', { result: '<say>Done.</say> Details.' });
  assert.strictEqual(t.payload.say, 'Done.');
  assert.strictEqual(q.pending('c1'), 0);
});

test('a say-less reply that is the only one is released by flushHeld, so the orb never waits forever', () => {
  const q = createTurnQueue();
  q.push('c1', true);
  q.settleTurn('c1', { result: 'Plain answer without a tag. Second sentence.' });
  const t = q.flushHeld('c1');
  assert.ok(t.payload.say.startsWith('Plain answer'));
  assert.strictEqual(q.pending('c1'), 0);
  assert.strictEqual(q.flushHeld('c1'), null);
});

test('a non-voice turn and an error result still settle at once', () => {
  const q = createTurnQueue();
  q.push('c1', false);
  assert.strictEqual(q.settleTurn('c1', { result: 'x' }), null);
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { is_error: true, result: 'boom' }).payload.error, true);
});
