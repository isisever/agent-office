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

// ---- release-1.0 review fixes ----
test('cardKnown: ad-hoc cards match by their task (request adhoc), orders by request, chats by id', () => {
  const board = { tasks: [task({ id: 'a' }), task({ id: 'z', request: 'r1' })], requests: [{ id: 'adhoc', at: 1, prompt: '', tasks: ['a'] }, { id: 'r1', at: 1, prompt: '', tasks: ['z'] }] };
  const store = { ...BM.emptyStore(), chats: [{ id: 'c1' }] };
  assert.equal(BM.cardKnown(board, store, 'o:adhoc:a'), true);
  assert.equal(BM.cardKnown(board, store, 'o:adhoc:z'), false);   // z belongs to a real request
  assert.equal(BM.cardKnown(board, store, 'o:adhoc:nope'), false);
  assert.equal(BM.cardKnown(board, store, 'o:r1'), true);
  assert.equal(BM.cardKnown(board, store, 'o:r2'), false);
  assert.equal(BM.cardKnown(board, store, 'c1'), true);
});
test('retryPlan refuses a staged task and a request the board no longer knows; actionsFor hides Retry for a staged task', async () => {
  assert.equal(HQ.retryPlan({ tasks: [task({ status: 'blocked', after: 'p1' })], requests: [] }, 't1', 'x').error, 'has-after');
  assert.equal(HQ.retryPlan({ tasks: [task({ request: 'gone1' })], requests: [] }, 't1', 'x').error, 'request-gone');
  const { actionsFor } = await import('../src/board-view.mjs');
  assert.deepEqual(actionsFor({ status: 'blocked', reason: 'after-blocked', after: 'p1' }), ['dismiss']);
  assert.ok(actionsFor({ status: 'failed' }).includes('retry'));
});
function retryDeps(board, dispatch) {
  const st = { board };
  return { st, deps: { load: () => st.board, save: (b) => { st.board = b; }, brief: () => 'Do it.', maxOpen: 50, dispatch } };
}
test('two concurrent retries send one task; later stages follow the new id', async () => {
  const board = { tasks: [task({ status: 'failed', request: 'r1' }), task({ id: 't2', request: 'r1', status: 'blocked', reason: 'after-failed', after: 't1' })], requests: [{ id: 'r1', at: 1, prompt: '', tasks: ['t1', 't2'] }] };
  let sent = 0;
  const { st, deps } = retryDeps(board, async (args) => { sent++; assert.equal(args.request, 'r1'); await new Promise((r) => setTimeout(r, 10)); return { id: 'n1', status: 'delivered' }; });
  const [a, b] = await Promise.all([HQ.retryTask(deps, 't1'), HQ.retryTask(deps, 't1')]);
  assert.equal(sent, 1);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal(st.board.tasks.find((t) => t.id === 't1').reason, 'dismissed');
  assert.equal(st.board.tasks.find((t) => t.id === 't2').after, 'n1');
});
test('a refused or throwing dispatch restores the old row', async () => {
  const board = { tasks: [task({ status: 'failed' })], requests: [] };
  const r1 = retryDeps(board, async () => ({ status: 'rejected', reason: 'open-cap' }));
  assert.equal((await HQ.retryTask(r1.deps, 't1')).refused, 'open-cap');
  assert.equal(r1.st.board.tasks[0].status, 'failed');
  const r2 = retryDeps(board, async () => { throw new Error('boom'); });
  assert.equal((await HQ.retryTask(r2.deps, 't1')).refused, 'failed');
  assert.equal(r2.st.board.tasks[0].status, 'failed');
});
test('a closed card reopens when a task later needs approval, blocks or is retried; stays closed otherwise', () => {
  const reqs = [{ id: 'r1', at: 1, prompt: '', tasks: ['t1'], summary: 's' }];
  const mk = (o) => ({ tasks: [task({ request: 'r1', at: 100, ...o })], requests: reqs });
  const store = { ...BM.emptyStore(), orders: { r1: { doneAt: 1000 } } };
  const col = (b) => BM.boardCards(b, store).cards.find((c) => c.id === 'o:r1').column;
  assert.equal(col(mk({ status: 'reported', finishedAt: 500 })), 'done');
  assert.equal(col(mk({ status: 'running', statusAt: 900 })), 'done');
  assert.equal(col(mk({ status: 'needs-approval', statusAt: 2000 })), 'needs-you');
  assert.equal(col(mk({ status: 'running', statusAt: 2000 })), 'working');
  assert.equal(col(mk({ status: 'running', at: 3000 })), 'working');   // a retried (new) task
});
test('setStatus stamps statusAt', () => {
  const b = HQ.setStatus({ tasks: [task({ status: 'running' })], requests: [] }, 't1', 'needs-approval', '', 777);
  assert.equal(b.tasks[0].statusAt, 777);
});
