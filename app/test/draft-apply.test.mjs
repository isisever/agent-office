import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDraft } from '../src/draft-apply.mjs';
import { accountChoices, accountToSet } from '../src/studio-account-picker.mjs';

const tick = () => new Promise((r) => setTimeout(r, 5));

test('applyDraft: account first, and each setter waits for the previous one to finish', async () => {
  const log = [];
  const step = (name) => async () => { log.push(`start ${name}`); await tick(); log.push(`end ${name}`); };
  const map = new Map([['backup', step('backup')], ['account', step('account')], ['manager', step('manager')]]);
  await applyDraft(map);
  assert.deepEqual(log, ['start account', 'end account', 'start backup', 'end backup', 'start manager', 'end manager']);
});

test('applyDraft: a failing setter is reported and the rest still run', async () => {
  const errors = [];
  let ran = false;
  await applyDraft(new Map([['account', async () => { throw new Error('boom'); }], ['group', () => { ran = true; }]]), (e) => errors.push(e.message));
  assert.deepEqual(errors, ['boom']);
  assert.equal(ran, true);
});

test('account pick: same account with a stale home still goes through', () => {
  const choices = accountChoices([{ id: 'a' }, { id: 'b' }], 'a');
  assert.equal(accountToSet(choices, 'a', false), null);
  assert.equal(accountToSet(choices, 'a', true), 'a');
  assert.equal(accountToSet(choices, 'b', false), 'b');
});
