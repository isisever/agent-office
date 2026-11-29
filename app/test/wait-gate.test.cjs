'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { skipsPrompts, gateOffice, gateLive } = require('../src/wait-gate.js');

const w = { tool: 'Bash', since: 1 };

test('skipsPrompts: the switch or a tab started with skip', () => {
  assert.equal(skipsPrompts({ skip: true }), true);
  assert.equal(skipsPrompts({ startedSkip: true }), true);
  assert.equal(skipsPrompts({}), false);
  assert.equal(skipsPrompts(), false);
});

test('gateOffice clears waiting only for skip projects', () => {
  const out = gateOffice([{ name: 'webko', waiting: w }, { name: 'b', waiting: w }, { name: 'c', waiting: null }], new Set(['webko']));
  assert.equal(out[0].waiting, null);
  assert.deepEqual(out[1].waiting, w);   // a real request still waits (auto-approve only, or asking mode)
  assert.equal(out[2].waiting, null);
});

test('gateOffice keeps the list when nothing skips, and takes arrays', () => {
  const list = [{ name: 'a', waiting: w }];
  assert.equal(gateOffice(list, new Set()), list);
  assert.equal(gateOffice(list, ['a'])[0].waiting, null);
  assert.equal(gateOffice(null, ['a']), null);
});

test('gateLive: approval becomes working under skip only', () => {
  assert.equal(gateLive('approval', true), 'working');
  assert.equal(gateLive('approval', false), 'approval');
  assert.equal(gateLive('working', true), 'working');
  assert.equal(gateLive(undefined, true), undefined);
});

test('a resolved request disappears: no waiting left means no badge', () => {
  assert.equal(gateOffice([{ name: 'a', waiting: null }], ['x'])[0].waiting, null);
});
