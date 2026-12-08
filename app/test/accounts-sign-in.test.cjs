const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/accounts.js');

test('normalizeAccounts keeps needsSignIn (set by an iCloud restore) and drops other unknown fields', () => {
  const out = A.normalizeAccounts([{ id: 'w', label: 'Work', configDir: '/x/w', needsSignIn: true, junk: 1 }, { id: 'v', label: 'V', configDir: '/x/v', needsSignIn: false }]);
  assert.equal(out[1].needsSignIn, true); assert.equal(out[1].junk, undefined);
  assert.ok(!('needsSignIn' in out[2]));
});
