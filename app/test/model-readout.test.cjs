'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { modelOfMessage, modelAfterSet } = require('../src/model-readout.js');

test('init event carries the model', () => {
  assert.strictEqual(modelOfMessage({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }), 'claude-opus-5-5');
});
test('top-level assistant message carries message.model', () => {
  assert.strictEqual(modelOfMessage({ type: 'assistant', message: { model: 'claude-sonnet-5-5' } }), 'claude-sonnet-5-5');
});
test('sub-agent, synthetic, empty and foreign messages say nothing', () => {
  assert.strictEqual(modelOfMessage({ type: 'assistant', parent_tool_use_id: 't1', message: { model: 'x' } }), '');
  assert.strictEqual(modelOfMessage({ type: 'assistant', message: { model: '<synthetic>' } }), '');
  assert.strictEqual(modelOfMessage({ type: 'assistant', message: {} }), '');
  assert.strictEqual(modelOfMessage({ type: 'system', subtype: 'other', model: 'x' }), '');
  assert.strictEqual(modelOfMessage({ type: 'result', model: 'x' }), '');
  assert.strictEqual(modelOfMessage(null), '');
  assert.strictEqual(modelOfMessage({ type: 'system', subtype: 'init', model: 5 }), '');
});
test('model is capped at 100 characters', () => {
  assert.strictEqual(modelOfMessage({ type: 'system', subtype: 'init', model: 'm'.repeat(300) }).length, 100);
});
test('after set_model the readout uses the resolved id, else the value, and keeps the current one for the default', () => {
  const models = [{ value: 'opus', resolved: 'claude-opus-5-5' }];
  assert.strictEqual(modelAfterSet('opus', models, 'claude-sonnet-5-5'), 'claude-opus-5-5');
  assert.strictEqual(modelAfterSet('haiku', models, 'a'), 'haiku');
  assert.strictEqual(modelAfterSet('', models, 'claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.strictEqual(modelAfterSet('opus', undefined, ''), 'opus');
});
