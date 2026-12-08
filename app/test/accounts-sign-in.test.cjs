const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/accounts.js');

test('normalizeAccounts keeps needsSignIn (set by an iCloud restore) and drops other unknown fields', () => {
  const out = A.normalizeAccounts([{ id: 'w', label: 'Work', configDir: '/x/w', needsSignIn: true, junk: 1 }, { id: 'v', label: 'V', configDir: '/x/v', needsSignIn: false }]);
  assert.equal(out[1].needsSignIn, true); assert.equal(out[1].junk, undefined);
  assert.ok(!('needsSignIn' in out[2]));
});

test('clearSignedIn drops needsSignIn only once the account is signed in', () => {
  const list = A.normalizeAccounts([{ id: 'w', label: 'W', configDir: '/x/w', needsSignIn: true }]);
  assert.equal(A.clearSignedIn(list, 'w', 'out'), list);
  assert.equal(A.clearSignedIn(list, 'w', 'checking'), list);
  const next = A.clearSignedIn(list, 'w', 'in');
  assert.ok(!('needsSignIn' in next[1])); assert.equal(next[1].configDir, '/x/w');
});

test('wiring: sidebar shows the badge for needsSignIn and main clears it after an auth check', () => {
  const fs = require('fs'), path = require('path');
  const sb = fs.readFileSync(path.join(__dirname, '../renderer/sidebar.js'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(sb, /a\.needsSignIn && auth\.state !== 'in'/); assert.match(sb, /t\('sidebar\.signInAgain'\)/);
  assert.match(main, /A\.clearSignedIn\(state\.accounts, id, auths\.get\(id\)\.state\)/);
});

test('wiring: restore commits with accounts sent and re-checks login of restored accounts', () => {
  const main = require('fs').readFileSync(require('path').join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /\{ accounts: true \}\);\n\s+for \(const a of r\.accounts\) checkAuth\(a\.id/);
});
