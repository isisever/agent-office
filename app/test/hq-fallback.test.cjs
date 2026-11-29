const test = require('node:test');
const assert = require('node:assert');
const HQ = require('../src/hq.js');

test('fallbackArgs: none without a fallback model', () => {
  assert.deepStrictEqual(HQ.fallbackArgs(HQ.hqProject({}, '/d')), []);
});
test('fallbackArgs: passes a configured fallback', () => {
  const p = HQ.hqProject({ bossModel: 'opus', fallbackModel: 'sonnet' }, '/d');
  assert.deepStrictEqual(HQ.fallbackArgs(p), ['--fallback-model', 'sonnet']);
});
test('fallbackArgs: Auto main model still passes the fallback', () => {
  assert.deepStrictEqual(HQ.fallbackArgs(HQ.hqProject({ fallbackModel: 'sonnet' }, '/d')), ['--fallback-model', 'sonnet']);
});
test('fallbackArgs: equal to the main model is dropped', () => {
  assert.deepStrictEqual(HQ.fallbackArgs({ bossModel: 'opus', fallbackModel: 'opus' }), []);
  assert.strictEqual(HQ.normalizeHq({ bossModel: 'opus', fallbackModel: 'opus' }).fallbackModel, undefined);
});
test('normalizeHq: invalid fallback is dropped', () => {
  assert.strictEqual(HQ.normalizeHq({ fallbackModel: 'not a model!' }).fallbackModel, undefined);
  assert.strictEqual(HQ.normalizeHq({ fallbackModel: 'sonnet' }).fallbackModel, 'sonnet');
});
