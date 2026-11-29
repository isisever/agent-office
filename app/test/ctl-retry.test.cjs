'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../src/link-wire.js');
const { ctlRetry, refusedKey } = require('../src/ctl-retry.js');

const task = (o = {}) => ({ id: 't1', title: 'Fix it', project: 'p', status: 'failed', type: 'bugfix', request: 'adhoc', ...o });
function rig(tasks) {
  let board = { tasks, requests: [] };
  const dispatched = [];
  return {
    dispatched,
    board: () => board,
    deps: {
      load: () => board, save: (b) => { board = b; }, maxOpen: 10, writable: true,
      brief: () => '# Fix it\n\nProject: p (this Mac)\n\nDo the thing.\n',
      dispatch: async (args) => { await null; dispatched.push(args); return { id: 'n' + dispatched.length, status: 'queued' }; },
    },
  };
}

test('two identical retry ops produce exactly one retry', async () => {
  const r = rig([task()]);
  const [a, b] = await Promise.all([ctlRetry(r.deps, 't1'), ctlRetry(r.deps, 't1')]);
  assert.deepEqual([a, b].sort(), ['not-retryable', 'ok']);
  assert.equal(r.dispatched.length, 1);
  assert.equal(await ctlRetry(r.deps, 't1'), 'not-retryable');
  assert.equal(r.dispatched.length, 1);
});

test('a task with `after` is refused with the desktop refusal text', async () => {
  const r = rig([task({ after: 't0' })]);
  assert.equal(await ctlRetry(r.deps, 't1'), 'has-after');
  assert.equal(r.dispatched.length, 0);
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../locales/en.json'), 'utf8'));
  const text = en.hq.stage.refused[refusedKey('has-after')];
  assert.equal(text, 'This stage can no longer be continued here.');
  // the iOS wording must stay identical to the locale text
  const swift = fs.readFileSync(path.join(__dirname, '../../ios/AgentOfficeRemote/WorkletModel.swift'), 'utf8');
  for (const k of ['notResumable', 'openCap', 'readOnly']) assert.ok(swift.includes(en.hq.stage.refused[k]), k);
});

test('read-only and malformed ids are refused without dispatching', async () => {
  const r = rig([task()]);
  assert.equal(await ctlRetry({ ...r.deps, writable: false }, 't1'), 'read-only');
  assert.equal(await ctlRetry(r.deps, '../x'), 'not-retryable');
  assert.equal(r.dispatched.length, 0);
});

test('link-wire validates ctl-retry and its ack', () => {
  assert.deepEqual(W.validateCtl({ t: 'ctl-retry', id: 'a1', task: 't1' }), { t: 'ctl-retry', id: 'a1', task: 't1' });
  for (const bad of [{ id: 'a1' }, { id: 'a1', task: '' }, { id: 'a1', task: 5 }, { id: 'a1', task: 'x y' }, { id: 'a1', task: 'a'.repeat(65) }, { id: 'a1', task: '../x' }, { task: 't1' }, { id: '', task: 't1' }]) {
    assert.equal(W.validateCtl({ t: 'ctl-retry', ...bad }), null, JSON.stringify(bad));
  }
  assert.ok(W.validateCtl({ t: 'ctl-ack', id: 'a1', op: 'retry', status: 'rejected', reason: 'has-after' }));
  assert.equal(W.validateCtl({ t: 'ctl-ack', id: 'a1', op: 'retry', status: 'rejected', reason: 'bogus' }), null);
});
