'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { liveServersOf, liveDiffers, isConnector } = require('../src/mcp-live.js');

const init = (mcp_servers) => ({ type: 'system', subtype: 'init', session_id: 's', mcp_servers });

test('reads names and statuses from the init message', () => {
  const r = liveServersOf(init([{ name: 'office', status: 'connected' }, { name: 'claude.ai Figma', status: 'needs-auth' }, { name: 'x', status: 'failed' }]));
  assert.deepStrictEqual(r, [
    { name: 'office', status: 'connected', connector: false },
    { name: 'claude.ai Figma', status: 'needs-auth', connector: true },
    { name: 'x', status: 'failed', connector: false },
  ]);
});

test('other messages return null; init without servers returns an empty list', () => {
  assert.strictEqual(liveServersOf({ type: 'assistant' }), null);
  assert.strictEqual(liveServersOf(null), null);
  assert.deepStrictEqual(liveServersOf({ type: 'system', subtype: 'init' }), []);
});

test('ignores junk entries, maps unknown statuses, never copies other fields', () => {
  const r = liveServersOf(init([null, { status: 'connected' }, { name: '  ' }, { name: 'a', status: 'weird', token: 'secret' }]));
  assert.deepStrictEqual(r, [{ name: 'a', status: 'unknown', connector: false }]);
});

test('connector detection', () => {
  assert.ok(isConnector('claude.ai Postiz'));
  assert.ok(!isConnector('postiz'));
});

test('liveDiffers: a configured server missing live, connectors ignored, no live list means no hint', () => {
  const live = [{ name: 'a' }, { name: 'claude.ai Figma' }];
  assert.strictEqual(liveDiffers(['a'], live), false);
  assert.strictEqual(liveDiffers(['a', 'b'], live), true);
  assert.strictEqual(liveDiffers(['claude.ai Other'], live), false);
  assert.strictEqual(liveDiffers(['b'], null), false);
});
