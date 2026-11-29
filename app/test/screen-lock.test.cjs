// Locked screen: node --test app/test/screen-lock.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SL = require('../src/screen-lock.js');
const V = require('../src/vpn.js');

test('lock state is tracked and the error carries the screen-locked code', () => {
  assert.equal(SL.isLocked(), false);
  SL.setLocked(true);
  assert.equal(SL.isLocked(), true);
  const e = SL.lockedError('Driving FortiClient');
  assert.equal(e.code, 'screen-locked');
  assert.match(e.message, /^screen-locked:/);
  SL.setLocked(false);
  assert.equal(SL.isLocked(), false);
});

test('FortiClient UI scripting fails fast with screen-locked and never spawns osascript', async () => {
  const calls = [];
  const execFile = (file, args, o, cb) => {
    if (typeof o === 'function') cb = o;
    calls.push(file);
    if (file.endsWith('scutil')) return cb(null, 'Available network connection services in the current set (*=enabled):\n* (Disconnected)   8A1B2C3D-0000-4000-8000-000000000009 VPN (com.fortinet.forticlient.macos.vpn) "VPN"   [VPN:com.fortinet.forticlient.macos.vpn]\n', '');
    if (file.endsWith('plutil')) return cb(null, JSON.stringify({ Protalya: {} }), '');
    return cb(null, 'ok\n', '');
  };
  SL.setLocked(true);
  try {
    await assert.rejects(V.forticlientAdapter(execFile, { sleep: async () => {}, settleMs: 0 }).up('Protalya'), /screen-locked/);
    assert.equal(calls.some((f) => f.endsWith('osascript')), false);
  } finally { SL.setLocked(false); }
});

test('Link.nudge looks every paired topic up again after a wake or unlock (phone link reconnect)', async () => {
  const os = require('node:os'); const path = require('node:path');
  const { Link } = require('../src/link.js');
  const refreshed = []; const joined = [];
  const kp = { publicKey: Buffer.alloc(32, 7), secretKey: Buffer.alloc(64, 7) };
  const l = new Link({ confirmPair: async () => true, keyPair: kp, name: 'Laptop', reportsFile: path.join(os.tmpdir(), `nudge-${process.pid}.json`),
    swarmFactory: () => ({ join: (topic) => { joined.push(topic); return { flushed: async () => {}, refresh: async () => { refreshed.push(topic); } }; }, on: () => {}, leave: async () => {}, destroy: async () => {} }) });
  assert.equal(l.nudge(), 0);   // no swarm yet: nothing to do
  l.devices = [{ pub: 'aa'.repeat(32), name: 'iPhone' }, { pub: 'bb'.repeat(32), name: 'No secret' }];
  l.secrets = { ['aa'.repeat(32)]: '01'.repeat(32) };
  l.ensureSwarm();
  joined.length = 0;
  assert.equal(l.nudge(), 1);
  assert.equal(joined.length, 1);
  assert.equal(refreshed.length, 1);
  await l.destroy?.();
});

test('Away mode keeps the screen unlocked for UI scripting (no screen-locked fast-fail)', () => {
  SL.setLocked(true);
  SL.setAwayProbe(() => true);
  assert.equal(SL.isLocked(), false);
  SL.setAwayProbe(() => false);
  assert.equal(SL.isLocked(), true);
  SL.setLocked(false);
});
