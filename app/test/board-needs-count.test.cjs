'use strict';
const test = require('node:test');
const assert = require('node:assert');
const BM = require('../src/board-model.js');

const task = (id, status, extra = {}) => ({ id, title: id, project: 'p', status, ...extra });

test('needsYouCount is 0 for an empty or malformed board', () => {
  assert.strictEqual(BM.needsYouCount(null), 0);
  assert.strictEqual(BM.needsYouCount({}), 0);
  assert.strictEqual(BM.needsYouCount({ tasks: [] }), 0);
  assert.strictEqual(BM.needsYouCount({ tasks: [null, task('a', 'running'), task('b', 'reported')] }), 0);
});

test('needsYouCount counts the tasks waiting on the person and matches needsYouRows', () => {
  const board = { tasks: [task('a', 'needs-approval'), task('b', 'failed'), task('c', 'running'), task('d', 'rejected', { reason: 'dismissed' }),
    task('e', 'rejected', { reason: 'timeout' }), task('f', 'blocked')] };
  assert.strictEqual(BM.needsYouCount(board), 4);
  assert.strictEqual(BM.needsYouCount(board), BM.needsYouRows(board).length);
});

test('needsYouCount is not capped at the phone row limit', () => {
  const tasks = Array.from({ length: 30 }, (_, i) => task(`t${i}`, 'failed'));
  assert.strictEqual(BM.needsYouRows({ tasks }).length, 20);
  assert.strictEqual(BM.needsYouCount({ tasks }), 30);
});

test('boardNeedsCount counts exactly the Needs-you column, chat cards included', () => {
  const board = { tasks: [task('a', 'needs-approval'), task('c', 'running')], requests: [] };
  const store = BM.loadStore({ chats: [{ sessionId: '11111111-1111-4111-8111-111111111111', column: 'needs-you', at: 1 }, { sessionId: '22222222-2222-4222-8222-222222222222', column: 'working', at: 2 }, { sessionId: '33333333-3333-4333-8333-333333333333', column: 'needs-you', at: 3, closedAt: 9 }] });
  const col = BM.boardCards(board, store).columns.find((c) => c.id === 'needs-you');
  assert.strictEqual(BM.boardNeedsCount(board, store), col.cards.length);
  assert.ok(col.cards.includes('c:11111111-1111-4111-8111-111111111111'));
  assert.strictEqual(BM.boardNeedsCount({ tasks: [] }, BM.loadStore({})), 0);
});
