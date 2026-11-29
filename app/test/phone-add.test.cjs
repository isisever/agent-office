'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../src/phone-add.mjs');

test('blocker: old preload and a foreign open pairing only a missing API blocks', async () => {
  const { phoneAddBlocker } = await load();
  assert.equal(phoneAddBlocker({}, false), 'unsupported');
  // a device code (or a join) left open must not block the phone button: invite() replaces it
  assert.equal(phoneAddBlocker({ pairing: { kind: null, code: 'x-y' } }, true), null);
  assert.equal(phoneAddBlocker({ pairing: { kind: null, code: null } }, true), null);
  assert.equal(phoneAddBlocker({ pairing: { kind: 'controller', code: 'a-b' } }, true), null);
  assert.equal(phoneAddBlocker({ pairing: null, error: 'off' }, true), null);
});

test('outcome: a controller code is success, everything else names a reason', async () => {
  const { phoneAddOutcome } = await load();
  assert.equal(phoneAddOutcome({ pairing: { kind: 'controller', code: 'a-b-c' } }), null);
  assert.equal(phoneAddOutcome(undefined), 'failed');
  assert.equal(phoneAddOutcome({ pairing: null, error: 'off', phoneError: 'off' }), 'off');
  assert.equal(phoneAddOutcome({ pairing: null, error: 'keys-decrypt', phoneError: 'keys-decrypt' }), 'error');
  assert.equal(phoneAddOutcome({ pairing: null, error: null, phoneError: 'failed' }), 'failed');
  assert.equal(phoneAddOutcome({ pairing: null, error: null }), 'nocode');
  assert.equal(phoneAddOutcome({ pairing: { kind: null, code: 'x' }, error: null }), 'nocode');
});

test('every problem key has an en and a tr string', async () => {
  for (const f of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', `${f}.json`), 'utf8'));
    for (const k of ['unsupported', 'off', 'error', 'failed', 'nocode']) assert.ok(j.devices.phones.problem[k], `${f} ${k}`);
  }
});

test('invite() replaces an open pairing of the other kind, in any order, repeatedly', async () => {
  const { Link } = require('../src/link.js');
  const fake = {
    pairing: null,
    now: () => 1,
    async cancelPairing() { this.pairing = null; },
    startPairing(role, code, _a, _b, kind) { this.pairing = { role, code, kind, expiresAt: 9 }; return { flushed: async () => {} }; },
  };
  for (const kind of [null, 'controller', 'controller', null, 'controller']) {
    const r = await Link.prototype.invite.call(fake, { kind });
    assert.ok(r.code);
    assert.equal(fake.pairing.kind, kind);
    assert.equal(fake.pairing.code, r.code);
  }
});
