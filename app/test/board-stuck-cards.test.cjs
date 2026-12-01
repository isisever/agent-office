'use strict';
// A request card must leave "waiting" (Needs you) once the waiting condition is gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const RQ = require('../src/board-requests.js');
const BM = require('../src/board-model.js');

const rec = (over = {}) => ({ id: 'qabcdef01', projectId: 'p1', ptyId: 'pty1', project: 'Proj', account: 'Acct', sessionId: '', title: 'Add a thing', type: 'feature', ...over });
const columnOf = (l) => RQ.card(l[0]).column;

test('local: a waiting card closes once the transcript moved past the pending ask', () => {
  let l = RQ.add([], rec(), 1000);
  l = RQ.observe(l, 'pty1', { busy: false, waiting: true }, 2000);
  assert.equal(columnOf(l), 'needs-you');
  // the ask is still reported pending, but the session was written to well after the wait began and the tab is idle
  l = RQ.observe(l, 'pty1', { busy: false, waiting: true, activityAt: 2000 + RQ.GRACE_MS + 1 }, 3000);
  assert.equal(l[0].state, 'done');
  assert.equal(columnOf(l), 'done');
});

test('local: a waiting card stuck for a day with no activity is closed as interrupted', () => {
  let l = RQ.observe(RQ.add([], rec(), 1000), 'pty1', { waiting: true }, 2000);
  l = RQ.observe(l, 'pty1', { waiting: true }, 2000 + RQ.WAIT_STALE_MS);
  assert.equal(l[0].state, 'failed');
  assert.equal(l[0].reason, 'interrupted');
  assert.equal(columnOf(l), 'done');
});

test('a failed card is closed, not waiting on the person', () => {
  const l = RQ.observe(RQ.add([], rec(), 1000), 'pty1', { busy: false }, 1000 + RQ.GRACE_MS);
  assert.equal(l[0].state, 'failed');
  assert.equal(columnOf(l), 'done');
});

test('remote-origin: a card whose tab is not live here (linked machine) closes as interrupted', () => {
  const l = RQ.observe(RQ.add([], rec({ ptyId: 'remote-9', account: 'Gurkan | ThinkOne' }), 1000), 'remote-9', { waiting: true }, 2000);
  assert.equal(columnOf(l), 'needs-you');
  const g = RQ.detachGone(l, new Set(['pty1']), 5000);
  assert.equal(g[0].state, 'failed');
  assert.equal(g[0].reason, 'interrupted');
  assert.equal(columnOf(g), 'done');
});

test('on load: open and waiting cards of a previous run are closed, history is kept', () => {
  const raw = { v: 1, chats: [], orders: {}, taskSids: [], reqs: [
    { id: 'qabcdef01', ptyId: 'pty1', title: 'a', state: 'waiting', at: Date.now() - 5000, busySeen: true },
    { id: 'qabcdef02', ptyId: 'pty2', title: 'b', state: 'running', at: Date.now() - 5000 },
    { id: 'qabcdef03', ptyId: 'pty3', title: 'c', state: 'failed', reason: 'never-started', at: Date.now() - 9000, endedAt: Date.now() - 8000 } ] };
  const store = BM.loadStore(raw);
  assert.equal(store.reqs.length, 3);
  assert.ok(store.reqs.every((r) => !RQ.isOpen(r)));
  const cols = BM.boardCards({}, store).columns.find((c) => c.id === 'needs-you').cards;
  assert.equal(cols.length, 0);
});
