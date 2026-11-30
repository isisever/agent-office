'use strict';
const test = require('node:test');
const assert = require('node:assert');
const G = require('../src/mcp-guard.js');
const LEAN = require('../src/mcp-lean.js');
const P = require('../src/projects.js');

const boundary = { type: 'system', subtype: 'compact_boundary' };
const MIN = 60 * 1000;

test('thrash detector: 3 compact boundaries within 10 minutes', () => {
  const d = G.createThrashDetector();
  assert.equal(d.feed(boundary, 0), false);
  assert.equal(d.feed(boundary, 2 * MIN), false);
  assert.equal(d.feed(boundary, 5 * MIN), true);
  assert.equal(d.state(5 * MIN).thrashing, true);
});

test('thrash detector: boundaries spread over more than 10 minutes do not count', () => {
  const d = G.createThrashDetector();
  for (const t of [0, 6 * MIN, 12 * MIN, 18 * MIN]) d.feed(boundary, t);
  assert.equal(d.state(18 * MIN).thrashing, false);
  assert.equal(d.state(18 * MIN).compacts, 2);
});

test('thrash text: user or plain assistant text never trips it; an error result or flagged API error does', () => {
  const d = G.createThrashDetector();
  assert.equal(d.feed({ type: 'user', message: { content: 'what does "Autocompact is thrashing" mean?' } }), false);
  assert.equal(d.feed({ type: 'assistant', message: { content: [{ type: 'text', text: 'Autocompact is thrashing means...' }] } }), false);
  assert.equal(d.feed({ type: 'result', is_error: false, result: 'Autocompact is thrashing' }), false);
  assert.equal(d.feed({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'Autocompact is thrashing' }] } }), true);
});

test('needs-auth is not a failed server; a fresh detector starts clean', () => {
  assert.deepEqual(G.failedServersOf([{ name: 'claude.ai Figma', status: 'needs-auth' }, { name: 'x', status: 'failed' }]), [{ name: 'x', status: 'failed' }]);
  assert.equal(G.createThrashDetector().state().thrashing, false);
});

test('thrash detector: the error text alone trips it, in a result or an assistant message', () => {
  const a = G.createThrashDetector();
  assert.equal(a.feed({ type: 'result', is_error: true, result: 'API Error: Autocompact is thrashing: the context refilled' }), true);
  const b = G.createThrashDetector();
  assert.equal(b.feed({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'Autocompact is thrashing' }] } }), true);
  assert.equal(G.createThrashDetector().feed({ type: 'result', result: 'all good' }), false);
});

test('MCP tool count from init, failed servers keep only name and status', () => {
  const d = G.createThrashDetector();
  d.feed({ type: 'system', subtype: 'init', tools: ['Read', 'mcp__a__x', 'mcp__a__y', 'mcp__b__z'] });
  assert.equal(d.state().toolCount, 3);
  const failed = G.failedServersOf([
    { name: 'odoo-erp', status: 'failed', connector: false, headers: { Authorization: 'Bearer SECRET' } },
    { name: 'ok', status: 'connected' }, { name: 'bpm', status: 'needs-auth' },
  ]);
  assert.deepEqual(failed, [{ name: 'odoo-erp', status: 'failed' }]);
  assert.ok(!JSON.stringify(failed).includes('SECRET'));
});

const servers = { shared: { s1: { url: 'https://s1' } }, own: { o1: { command: 'o1' } }, app: { a1: { url: 'https://a1' } }, extra: { 'agent-office': { url: 'https://office' } } };

test('mcpOnly: the strict config holds only the selected servers plus the office server', () => {
  const r = LEAN.sessionMcp({ kind: 'boss', ...servers, only: ['o1', 'a1'] });
  assert.deepEqual(Object.keys(r.servers).sort(), ['a1', 'agent-office', 'o1']);
  assert.equal(r.strict, true);
  const none = LEAN.sessionMcp({ kind: 'boss', ...servers, only: [] });
  assert.deepEqual(Object.keys(none.servers), ['agent-office']);
  assert.equal(none.strict, true);
});

test('mcpOnly absent: the default config is unchanged and not strict', () => {
  const r = LEAN.sessionMcp({ kind: 'boss', ...servers });
  assert.deepEqual(Object.keys(r.servers).sort(), ['a1', 'agent-office', 's1']);
  assert.equal(r.strict, false);
  assert.deepEqual(LEAN.sessionMcp({ kind: 'boss', ...servers, only: null }), r);
});

test('project setting: setProjectMcpOnly stores a list, null clears it', () => {
  const state = { projects: [{ id: 'p1', name: 'x', dir: '/tmp/x' }] };
  const set = P.setProjectMcpOnly(state, 'p1', ['a', 'a', ' b ', 3]);
  assert.deepEqual(set.projects[0].mcpOnly, ['a', 'b']);
  assert.equal(P.setProjectMcpOnly(set, 'p1', ['a', 'b']), set);
  assert.equal('mcpOnly' in P.setProjectMcpOnly(set, 'p1', null).projects[0], false);
});
