'use strict';
// A request card must leave "waiting" (Needs you) once the waiting condition is gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const RQ = require('../src/board-requests.js');
const BM = require('../src/board-model.js');

const rec = (over = {}) => ({ id: 'qabcdef01', projectId: 'p1', ptyId: 'pty1', project: 'Proj', account: 'Acct', sessionId: '', title: 'Add a thing', type: 'feature', ...over });
const columnOf = (l) => RQ.card(l[0]).column;

test('local: non-user transcript writes keep a waiting card waiting; a user reply closes it', () => {
  let l = RQ.observe(RQ.add([], rec(), 1000), 'pty1', { waiting: true, assistantAt: 1500 }, 2000);
  assert.equal(columnOf(l), 'needs-you');
  // subagent progress / hooks / tool results only move the assistant side or mtime, never userAt
  l = RQ.observe(l, 'pty1', { waiting: true, assistantAt: 2100, userAt: 0 }, 3000);
  assert.equal(l[0].state, 'waiting');
  // a second question restarts the wait: an older reply does not close it
  l = RQ.observe(l, 'pty1', { waiting: true, assistantAt: 3500, userAt: 3200 }, 4000);
  assert.equal(l[0].state, 'waiting');
  assert.equal(l[0].waitingAt, 3500);
  // a real reply after the question, tab idle: closed
  l = RQ.observe(l, 'pty1', { waiting: true, assistantAt: 3500, userAt: 3800 }, 5000);
  assert.equal(l[0].state, 'done');
  assert.equal(columnOf(l), 'done');
});

test('userAtFromTail counts typed user text only', () => {
  const ln = (o) => JSON.stringify(o);
  const t = [ln({ type: 'user', timestamp: '2026-01-01T00:00:01Z', message: { content: 'hi' } }),
    ln({ type: 'user', timestamp: '2026-01-01T00:00:09Z', message: { content: [{ type: 'tool_result', content: 'x' }] } }),
    ln({ type: 'user', isMeta: true, timestamp: '2026-01-01T00:00:10Z', message: { content: 'meta' } }),
    ln({ type: 'user', isSidechain: true, timestamp: '2026-01-01T00:00:11Z', message: { content: 'sub' } })].join('\n');
  assert.equal(RQ.userAtFromTail(t), Date.parse('2026-01-01T00:00:01Z'));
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

test('on load: cards of tabs not resumed close as interrupted, resumed tabs keep theirs; history kept', () => {
  const now = Date.now();
  const raw = { v: 1, chats: [], orders: {}, taskSids: [], reqs: [
    { id: 'qabcdef01', ptyId: 'pty1', title: 'a', state: 'waiting', at: now - 5000, busySeen: true },
    { id: 'qabcdef02', ptyId: 'pty2', title: 'b', state: 'running', at: now - 5000 },
    { id: 'qabcdef03', ptyId: 'pty3', title: 'c', state: 'failed', reason: 'never-started', at: now - 9000, endedAt: now - 8000 } ] };
  const store = BM.loadStore(raw);
  assert.equal(store.reqs.length, 3);
  // before the resume runs nothing is closed (a resumed tab reuses its ptyId)
  assert.equal(store.reqs.filter(RQ.isOpen).length, 2);
  // after it, pty2 was resumed and is live; pty1 is gone
  const after = RQ.detachGone(store.reqs, new Set(['pty2']), now);
  assert.equal(after.find((r) => r.id === 'qabcdef01').reason, 'interrupted');
  assert.equal(after.find((r) => r.id === 'qabcdef02').state, 'running');
  assert.equal(RQ.closeOpen(store.reqs, now, new Set(['pty2'])).filter(RQ.isOpen).length, 1);
  assert.equal(BM.boardCards({}, { ...store, reqs: after }).columns.find((c) => c.id === 'needs-you').cards.length, 0);
});
