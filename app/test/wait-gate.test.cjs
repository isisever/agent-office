'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { skipsPrompts, tabsAllSkip, gateOffice, gateLive } = require('../src/wait-gate.js');

const w = { tool: 'Bash', since: 1 };

test('skipsPrompts: only a tab started with skip; the switch alone does not count', () => {
  assert.equal(skipsPrompts({ startedSkip: true }), true);
  assert.equal(skipsPrompts({ skip: true }), false);   // switch on, tab started without skip: it still asks
  assert.equal(skipsPrompts({}), false);
  assert.equal(skipsPrompts(), false);
});

test('tabsAllSkip: every running tab started with skip, and at least one', () => {
  assert.equal(tabsAllSkip([true, true]), true);
  assert.equal(tabsAllSkip([true, false]), false);   // a busy tab started without skip keeps its approval
  assert.equal(tabsAllSkip([]), false);
  assert.equal(tabsAllSkip(undefined), false);
  // switch on, tab not started with skip: the approval stays visible
  const name = 'p';
  const skipNames = tabsAllSkip([skipsPrompts({ skip: true, startedSkip: false })]) ? [name] : [];
  assert.deepEqual(gateOffice([{ name, waiting: w }], skipNames)[0].waiting, w);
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
