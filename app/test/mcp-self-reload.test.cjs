'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const MSR = require('../src/mcp-self-reload.js');
const OM = require('../src/office-mcp.js');

test('office_reload_tools is a boss tool with no arguments', () => {
  const t = OM.TOOLS.find((x) => x.name === 'office_reload_tools');
  assert.ok(t);
  assert.deepEqual(t.inputSchema.properties, {});
  assert.ok(OM.toolsFor('some-project').some((x) => x.name === 'office_reload_tools'));
});

test('unknown session is rejected and nothing becomes pending', () => {
  const s = MSR.createSelfReload();
  assert.deepEqual(s.request('nope', false), { ok: false, reason: 'unknown-session' });
  assert.deepEqual(s.request('', true), { ok: false, reason: 'unknown-session' });
  assert.equal(s.isPending('nope'), false);
  assert.equal(s.tick('nope', { running: true, sessionId: 'x' }), 'none');
});

test('pending -> busy waits -> idle reloads once', () => {
  const s = MSR.createSelfReload();
  const r = s.request('tab1', true);
  assert.equal(r.ok, true);
  assert.match(r.text, /End your turn now/);
  assert.equal(s.isPending('tab1'), true);
  assert.equal(s.tick('tab1', { running: true, blocker: 'busy', sessionId: 'sid' }), 'wait');
  assert.equal(s.tick('tab1', { running: true, blocker: 'agents', sessionId: 'sid' }), 'wait');
  assert.equal(s.isPending('tab1'), true);
  assert.equal(s.tick('tab1', { running: true, blocker: '', sessionId: '' }), 'wait');   // idle but session id unknown yet
  assert.equal(s.tick('tab1', { running: true, blocker: '', sessionId: 'sid' }), 'reload');
  assert.equal(s.isPending('tab1'), false);
  assert.equal(s.tick('tab1', { running: true, blocker: '', sessionId: 'sid' }), 'none');   // consumed
});

test('a tab that ended or a request that expired is dropped', () => {
  let t = 0;
  const s = MSR.createSelfReload({ now: () => t, ttlMs: 1000 });
  s.request('a', true);
  assert.equal(s.tick('a', { running: false, sessionId: 'x' }), 'none');
  assert.equal(s.isPending('a'), false);
  s.request('b', true);
  t = 2000;
  assert.equal(s.tick('b', { running: true, blocker: 'busy', sessionId: 'x' }), 'none');
  assert.equal(s.isPending('b'), false);
});

test('continuation prompt text', () => {
  assert.ok(MSR.CONTINUE_PROMPT.startsWith('MCP servers reconnected; continue the previous task.'));
});

test('cooldown: a second request within the cooldown after a restart is refused', () => {
  let t = 0;
  const s = MSR.createSelfReload({ now: () => t, cooldownMs: 1000 });
  s.request('a', true);
  assert.equal(s.tick('a', { running: true, sessionId: 'x' }), 'reload');
  assert.deepEqual(s.request('a', true), { ok: false, reason: 'reloaded-recently' });
  assert.equal(s.isPending('a'), false);
  t = 1500;
  assert.equal(s.request('a', true).ok, true);
  assert.match(MSR.CONTINUE_PROMPT, /Do not call office_reload_tools again/);
});

test('cancel clears a pending request (any restart)', () => {
  const s = MSR.createSelfReload();
  s.request('a', true);
  s.cancel('a');
  assert.equal(s.tick('a', { running: true, sessionId: 'x' }), 'none');
});

test('reload-only server config lists one tool', () => {
  assert.equal(OM.serverConfig({ socket: 's', token: 't', reloadOnly: true }).env.AGENT_OFFICE_RELOAD_ONLY, '1');
  assert.equal(OM.serverConfig({ socket: 's', token: 't' }).env.AGENT_OFFICE_RELOAD_ONLY, undefined);
});
