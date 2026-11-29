'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/hq-answer.js');

test('cleanReply trims, caps and rejects non-text', () => {
  assert.equal(A.cleanReply('  yes  '), 'yes');
  assert.equal(A.cleanReply('   '), '');
  assert.equal(A.cleanReply(null), '');
  assert.equal(A.cleanReply('x'.repeat(A.MAX_REPLY + 50)).length, A.MAX_REPLY);
});

test('canReply only for a valid needs-approval task', () => {
  assert.equal(A.canReply({ id: 't1', status: 'needs-approval' }), true);
  assert.equal(A.canReply({ id: 't1', status: 'running' }), false);
  assert.equal(A.canReply({ id: '../x', status: 'needs-approval' }), false);
  assert.equal(A.canReply(null), false);
});

test('replyPlan answers the open ask, else sends a message, else nothing', () => {
  assert.deepEqual(A.replyPlan([{ id: 'a1', kind: 'question' }], ' ok '), { op: 'answer', askId: 'a1', answer: { text: 'ok' } });
  assert.deepEqual(A.replyPlan([], 'go on'), { op: 'send', text: 'go on' });
  assert.deepEqual(A.replyPlan(undefined, 'go on'), { op: 'send', text: 'go on' });
  assert.deepEqual(A.replyPlan([{ id: 'a1' }], '  '), { op: 'none' });
});

test('refusalOf passes known reasons through and collapses the rest to not-running', () => {
  for (const r of ['stale', 'failed', 'not-allowed', 'unsupported', 'locked']) assert.equal(A.refusalOf(r), r);
  for (const r of ['not-running', 'weird', undefined, false]) assert.equal(A.refusalOf(r), 'not-running');
});
