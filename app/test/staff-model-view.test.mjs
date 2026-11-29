import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staffModelChoices } from '../src/staff-view.mjs';
import { bossModelChoices } from '../src/engine-caps.mjs';

test('staffModelChoices: the Claude Boss model list, plus a stored custom id once', () => {
  const claude = bossModelChoices('claude');
  assert.deepEqual(staffModelChoices(claude, ''), claude);
  assert.deepEqual(staffModelChoices(claude, 'opus'), claude);
  const custom = staffModelChoices(claude, 'claude-custom-9');
  assert.equal(custom.length, claude.length + 1);
  assert.equal(custom.at(-1).value, 'claude-custom-9');
});
