import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVad, rmsOf } from '../src/voice-vad.mjs';

const run = (vad, seq) => seq.map(([rms, ms]) => vad.feed(rms, ms));
test('rmsOf: silence is 0, full scale is about 1', () => {
  assert.equal(rmsOf(new Int16Array(10)), 0);
  assert.ok(rmsOf(new Int16Array(10).fill(32767)) > 0.99);
  assert.equal(rmsOf(null), 0);
});
test('ends after speech followed by the silence window, not before', () => {
  const v = createVad({ silenceMs: 900 });
  const out = run(v, [[0, 100], [0.1, 100], [0.1, 100], [0.1, 100], ...Array(8).fill([0, 100]), [0, 100]]);
  assert.equal(out[0], 'wait');
  assert.equal(out[3], 'speech');
  assert.equal(out[10], 'speech');
  assert.equal(out[12], 'end');
});
test('a short click is not speech; nothing said times out', () => {
  const v = createVad({ maxWaitMs: 1000 });
  assert.equal(v.feed(0.5, 100), 'wait');
  assert.equal(v.feed(0, 100), 'wait');
  assert.equal(run(v, Array(7).fill([0, 100])).pop(), 'wait');
  assert.equal(v.feed(0, 100), 'timeout');
});
test('a turn that never stops is ended at the cap', () => {
  const v = createVad({ maxTurnMs: 1000 });
  assert.equal(run(v, Array(10).fill([0.2, 100])).pop(), 'end');
});
