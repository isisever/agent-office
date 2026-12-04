'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyBackgroundSwitches, SWITCHES } = require('../src/bg-switches');
const { createRecovery } = require('../renderer/rd-recover.js');

const fakeApp = () => { const seen = new Map(); return { seen, app: { commandLine: { appendSwitch: (k, v) => seen.set(k, v) } } }; };

test('background switches are applied on win32 only', () => {
  const win = fakeApp();
  assert.equal(applyBackgroundSwitches(win.app, 'win32'), true);
  for (const s of SWITCHES) assert.ok(win.seen.has(s), s);
  assert.match(win.seen.get('disable-features'), /CalculateNativeWinOcclusion/);
  for (const platform of ['darwin', 'linux']) {
    const other = fakeApp();
    assert.equal(applyBackgroundSwitches(other.app, platform), false);
    assert.equal(other.seen.size, 0, platform);
  }
});

test('background switches default to the real process.platform', () => {
  const { seen, app } = fakeApp();
  applyBackgroundSwitches(app);
  assert.equal(seen.size > 0, process.platform === 'win32');
});

test('a single encoder error is recoverable', () => {
  const r = createRecovery({ max: 3, windowMs: 10000, now: () => 0 });
  assert.equal(r.failure(), 'recover');
  assert.equal(r.failure(), 'recover');
});

test('three failures within the window are fatal', () => {
  let t = 0;
  const r = createRecovery({ max: 3, windowMs: 10000, now: () => t });
  assert.equal(r.failure(), 'recover'); t += 4000;
  assert.equal(r.failure(), 'recover'); t += 4000;
  assert.equal(r.failure(), 'fatal');
});

test('failures spread beyond the window never accumulate', () => {
  let t = 0;
  const r = createRecovery({ max: 3, windowMs: 10000, now: () => t });
  for (let i = 0; i < 20; i++) { assert.equal(r.failure(), 'recover', `failure ${i}`); t += 6000; }
  assert.ok(r.count() <= 2);
});

test('encoder rebuild falls back from hardware to software, then stays', () => {
  const { nextEncoderConfig } = require('../renderer/rd-recover.js');
  const hw = { codec: 'avc1.640033', hardwareAcceleration: 'prefer-hardware', width: 2, height: 2 };
  const sw = nextEncoderConfig(hw);
  assert.equal(sw.hardwareAcceleration, 'prefer-software');
  assert.equal(sw.codec, hw.codec);
  assert.equal(hw.hardwareAcceleration, 'prefer-hardware');
  assert.equal(nextEncoderConfig(sw), sw);
  const plain = { codec: 'vp8' };
  assert.equal(nextEncoderConfig(plain), plain);
});
