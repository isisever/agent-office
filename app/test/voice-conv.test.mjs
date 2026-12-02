import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampRate, orbState, blockMs, voiceOptions } from '../src/voice-conv.mjs';

test('clampRate keeps the rate inside the slider range', () => {
  assert.equal(clampRate(1), 1);
  assert.equal(clampRate('1.2'), 1.2);
  assert.equal(clampRate(9), 1.5);
  assert.equal(clampRate(0.1), 0.7);
  assert.equal(clampRate('x'), 1);
  assert.equal(clampRate(undefined), 1);
});

test('orbState maps the machine states to the four orb states', () => {
  assert.equal(orbState({ state: 'off' }), 'idle');
  assert.equal(orbState({ state: 'error' }), 'idle');
  assert.equal(orbState({ state: 'listening' }), 'listening');
  assert.equal(orbState({ state: 'thinking' }), 'thinking');
  assert.equal(orbState({ state: 'speaking' }), 'speaking');
  assert.equal(orbState(null), 'idle');
});

test('blockMs converts 16 kHz samples to milliseconds', () => {
  assert.equal(blockMs(1600), 100);
});

test('voiceOptions lists tr then en voices, best first, and drops other languages', () => {
  const voices = [
    { name: 'Amelie', lang: 'fr-FR', voiceURI: 'a', localService: true },
    { name: 'Samantha', lang: 'en-US', voiceURI: 's', localService: true },
    { name: 'Yelda', lang: 'tr-TR', voiceURI: 'y', localService: true },
    { name: 'Daniel (Premium)', lang: 'en-GB', voiceURI: 'd', localService: true },
  ];
  const list = voiceOptions(voices);
  assert.deepEqual(list.map((v) => v.value), ['y', 'd', 's']);
  assert.deepEqual(voiceOptions([]), []);
});
