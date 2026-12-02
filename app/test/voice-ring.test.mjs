import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioRing } from '../src/voice-ring.mjs';

const block = (n) => new Int16Array([n]).buffer;

test('the ring keeps about the last 500 ms of 100 ms blocks, oldest first', () => {
  const r = createAudioRing({ maxMs: 500 });
  for (let i = 1; i <= 8; i++) r.push(block(i), 100);
  assert.equal(r.ms, 500);
  assert.deepEqual(r.drain().map((b) => new Int16Array(b)[0]), [4, 5, 6, 7, 8]);
});

test('draining empties the ring; a short recording is returned whole', () => {
  const r = createAudioRing();
  r.push(block(1), 100); r.push(block(2), 100);
  assert.equal(r.drain().length, 2);
  assert.equal(r.ms, 0);
  assert.deepEqual(r.drain(), []);
});

test('one oversized block is kept rather than dropped', () => {
  const r = createAudioRing({ maxMs: 500 });
  r.push(block(1), 800);
  assert.equal(r.drain().length, 1);
});
