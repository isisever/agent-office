'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../src/link-wire.js');
const { stopPlan, runningCount, isRunning } = require('../src/stop-tasks.js');

test('stopPlan: only running tabs, GUI interrupted, terminal gets Esc', () => {
  const tabs = [{ pid: 'a', gui: true, busy: true }, { pid: 'b', gui: false, busy: true }, { pid: 'c', gui: true, busy: false }, { pid: 'd', gui: true, busy: false, workers: 2 }];
  assert.deepEqual(stopPlan(tabs), [{ pid: 'a', how: 'interrupt' }, { pid: 'b', how: 'esc' }, { pid: 'd', how: 'interrupt' }]);
  assert.deepEqual(stopPlan(tabs, 'a'), [{ pid: 'a', how: 'interrupt' }]);
  assert.deepEqual(stopPlan(tabs, 'c'), []);
  assert.deepEqual(stopPlan(null), []);
});

test('runningCount counts busy turns plus workers; isRunning', () => {
  assert.equal(runningCount([{ pid: 'a', gui: true, busy: true, workers: 2 }, { pid: 'b', gui: true, busy: false }]), 3);
  assert.equal(isRunning({ pid: 'x', gui: true, busy: false }), false);
});

test('wire: stop-ops cap, ctl-stop-task / ctl-stop-all frames and acks', () => {
  assert.ok(W.CTL_CAPS.includes('stop-ops'));
  assert.deepEqual(W.validateCtl({ t: 'ctl-stop-task', id: 'a', project: 'p1', task: 's1', x: 1 }), { t: 'ctl-stop-task', id: 'a', project: 'p1', task: 's1' });
  assert.equal(W.validateCtl({ t: 'ctl-stop-task', id: 'a', project: 'p1' }), null);
  assert.deepEqual(W.validateCtl({ t: 'ctl-stop-all', id: 'a', project: 'p1' }), { t: 'ctl-stop-all', id: 'a', project: 'p1' });
  assert.equal(W.validateCtl({ t: 'ctl-stop-all', id: 'a' }), null);
  for (const op of ['stop-task', 'stop-all']) assert.equal(W.validateCtl({ t: 'ctl-ack', id: 'a', op, status: 'done' }).op, op);
});
