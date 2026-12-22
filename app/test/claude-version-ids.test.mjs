import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { claudeVersionChoices } from '../src/engine-caps.mjs';

const P = createRequire(import.meta.url)('../src/projects.js');

const LIVE = [
  { value: 'default', resolved: 'claude-opus-5-6' },
  { value: 'claude-opus-5-5', resolved: 'claude-opus-5-5' },
  { value: 'sonnet', resolved: 'claude-sonnet-5-6' },
  { value: 'sonnet[1m]', resolved: 'claude-sonnet-5-6[1m]' },
  { value: 'haiku', resolved: 'claude-haiku-5-5' },
];

test('versioned ids come from the live list: by family, newest first, deduped', () => {
  assert.deepEqual(P.claudeVersionIds(LIVE), ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
  assert.deepEqual(P.newestPerFamily(P.claudeVersionIds(LIVE)), ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
});

test('without a live list the fallback holds the 5.6 ids', () => {
  for (const list of [null, [], [{ value: 'opus' }]]) {
    const ids = P.claudeVersionIds(list);
    assert.ok(ids.includes('claude-opus-5-6') && ids.includes('claude-sonnet-5-6'));
  }
});

test('a saved id that is no longer listed stays in the choices', () => {
  const choices = claudeVersionChoices(['claude-opus-5-6'], 'claude-opus-5-5');
  assert.deepEqual(choices.map((c) => c.value), ['claude-opus-5-6', 'claude-opus-5-5']);
  assert.equal(choices[0].label, 'Opus 5.6');
  assert.equal(claudeVersionChoices(['claude-opus-5-6'], 'my/custom').length, 1);
});
