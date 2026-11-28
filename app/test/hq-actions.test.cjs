'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const HQ = require('../src/hq.js');
const BM = require('../src/board-model.js');

const task = (o) => ({ id: 't1', request: 'adhoc', title: 'Fix it', machine: 'self', project: 'p', status: 'lost', at: 1, type: 'bugfix', ...o });

test('dismissTask marks a lost task rejected/dismissed and the board counts it as done', () => {
  const r = HQ.dismissTask({ tasks: [task()], requests: [] }, 't1');
  assert.equal(r.ok, true);
  assert.equal(r.board.tasks[0].reason, 'dismissed');
  assert.equal(BM.columnOf(r.board.tasks[0].status, r.board.tasks[0].reason), 'done');
});
test('dismissTask refuses running and already-handled tasks', () => {
  assert.equal(HQ.dismissTask({ tasks: [task({ status: 'running' })], requests: [] }, 't1').ok, false);
  assert.equal(HQ.dismissTask({ tasks: [task({ status: 'rejected', reason: 'cancelled' })], requests: [] }, 't1').ok, false);
});
test('retryPlan copies project, staff, title and brief text under the same request', () => {
  const md = '# Fix it\n\nProject: p (this Mac)\n\nDo the thing.\n';
  const r = HQ.retryPlan({ tasks: [task({ staff: 'ann' })], requests: [] }, 't1', md);
  assert.equal(r.ok, true);
  assert.deepEqual(r.args, { project: 'p', staff: 'ann', title: 'Fix it', task: 'Do the thing.', type: 'bugfix', request: 'adhoc' });
});
test('retryPlan: remote key, open cap and not-retryable refusals', () => {
  assert.equal(HQ.retryPlan({ tasks: [task({ machine: 'abcd', projectId: 'x1' })], requests: [] }, 't1', 'x').args.project, 'abcd:x1');
  assert.equal(HQ.retryPlan({ tasks: [task()], requests: [] }, 't1', 'x', { maxOpen: 0 }).error, 'open-cap');
  assert.equal(HQ.retryPlan({ tasks: [task({ status: 'running' })], requests: [] }, 't1', 'x').error, 'not-retryable');
});
test('ad-hoc tasks get one card each (o:adhoc:<id>) and can be closed', () => {
  const board = { tasks: [task({ id: 'a' }), task({ id: 'b', status: 'running' })], requests: [{ id: 'adhoc', at: 1, prompt: '', tasks: ['a', 'b'] }] };
  const v = BM.boardCards(board, BM.emptyStore());
  assert.deepEqual(v.cards.map((c) => c.id).sort(), ['o:adhoc:a', 'o:adhoc:b']);
  assert.equal(v.cards.find((c) => c.id === 'o:adhoc:a').column, 'needs-you');
  const d = BM.markDone(BM.emptyStore(), 'o:adhoc:a');
  assert.equal(d.ok, true);
  assert.equal(BM.boardCards(board, d.store).cards.find((c) => c.id === 'o:adhoc:a').column, 'done');
});
