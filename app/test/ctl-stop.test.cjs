'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stopTargets } = require('../src/ctl-stop.js');

test('a busy GUI turn is interrupted, every busy one', () => {
  const r = stopTargets([{ pid: 'a', gui: true, busy: false }, { pid: 'b', gui: true, busy: true }, { pid: 'c', gui: true, busy: true }]);
  assert.deepEqual(r, [{ pid: 'b', how: 'interrupt' }, { pid: 'c', how: 'interrupt' }]);
});

test('a terminal tab gets Esc instead of not-running', () => {
  assert.deepEqual(stopTargets([{ pid: 'a', gui: false, busy: false }]), [{ pid: 'a', how: 'esc' }]);
});

test('an idle GUI main tab is interrupted harmlessly', () => {
  assert.deepEqual(stopTargets([{ pid: 'a', gui: true, busy: false }]), [{ pid: 'a', how: 'interrupt' }]);
});

test('nothing open, nothing to stop', () => {
  assert.deepEqual(stopTargets([]), []);
  assert.deepEqual(stopTargets(null), []);
});
