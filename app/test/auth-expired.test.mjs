import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAuthExpiredError, shouldStartRelogin, shouldTriggerRelogin } from '../src/auth-expired.mjs';

const REAL = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs';

test('matches the real expired-login message', () => { assert.equal(isAuthExpiredError(REAL), true); });
test('matches other auth errors', () => {
  for (const s of ['API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired"}}', 'Please run claude login', 'Request failed with status 401 Unauthorized', 'Invalid authentication credentials'])
    assert.equal(isAuthExpiredError(s), true, s);
});
test('ignores unrelated errors and bad input', () => {
  for (const s of ["You've hit your session limit", 'Prompt is too long', 'Error 4015 in file', '', null, undefined, 5]) assert.equal(isAuthExpiredError(s), false, String(s));
});
test('starts once per account while active, once per error item', () => {
  const g = { active: new Set(), handled: new Set() };
  assert.equal(shouldStartRelogin({ text: REAL, key: 1 }, g, 'a'), true);
  assert.equal(shouldStartRelogin({ text: REAL, key: 1 }, g, 'a'), false);
  assert.equal(shouldStartRelogin({ text: REAL, key: 2 }, g, 'a'), false);
  assert.equal(shouldStartRelogin({ text: REAL, key: 3 }, g, 'b'), true);
  g.active.delete('a');
  assert.equal(shouldStartRelogin({ text: REAL, key: 4 }, g, 'a'), true);
  assert.equal(shouldStartRelogin({ text: 'nope', key: 5 }, g, 'c'), false);
});

test('matches /login, invalid key and revoked token errors', () => {
  for (const s of ['Please run /login', 'Invalid API key · Please run /login', 'OAuth token has been revoked', 'Your OAuth token was revoked'])
    assert.equal(isAuthExpiredError(s), true, s);
});
test('replay rule: only live, current, signed-out errors trigger', () => {
  const err = { kind: 'error', text: REAL };
  assert.equal(shouldTriggerRelogin(err, { live: true }), true);
  assert.equal(shouldTriggerRelogin(err, { live: false }), false);
  assert.equal(shouldTriggerRelogin(err, { live: true, superseded: true }), false);
  assert.equal(shouldTriggerRelogin(err, { live: true, authState: 'in' }), false);
  assert.equal(shouldTriggerRelogin({ kind: 'assistant', text: REAL }, { live: true }), false);
});
