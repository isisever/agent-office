'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/projects');
const { resolveStopTarget, closeMainTab, deskStart } = require('../src/ctl-ops.js');
const { createCtlQueue } = require('../src/ctl-queue.js');

function closeDeps(project) {
  let state = { projects: [project] };
  const calls = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); };
  const mk = () => new Map([['a', 1]]);
  const maps = [mk(), mk(), mk()];
  const lastSid = mk();
  const asleep = new Map();
  const deps = {
    P, getState: () => state, setState: (s) => { state = s; }, commit: rec('commit'), rememberClosed: rec('rememberClosed'),
    killPty: rec('killPty'), lastSid, forgetRevive: rec('forgetRevive'), perProjectMaps: maps,
    attachedFiles: { forget: rec('forget') }, asleep,
  };
  return { deps, calls, maps, lastSid, asleep, get state() { return state; } };
}

test('closeMainTab clears the saved session id so a restart starts fresh', () => {
  const h = closeDeps({ id: 'a', name: 'A', dir: '/x', sessionId: 'old-session' });
  closeMainTab(h.deps, P.findProject(h.state, 'a'));
  assert.ok(!P.findProject(h.state, 'a').sessionId);
  assert.deepEqual(h.asleep.get('a'), {});
  assert.ok(!h.lastSid.has('a'));
  for (const m of h.maps) assert.ok(!m.has('a'));
  const names = h.calls.map((c) => c[0]);
  for (const n of ['rememberClosed', 'killPty', 'forgetRevive', 'forget', 'commit']) assert.ok(names.includes(n), n);
  assert.ok(names.indexOf('rememberClosed') < names.indexOf('killPty'));
});

test('stop-task: a stale id is not-found and never picks another session', () => {
  const tabs = [{ pid: 'a', workerIds: [] }, { pid: 'a:2', workerIds: ['w1'] }];
  const openSessions = [{ sid: 's-1', pid: 'a' }];
  assert.deepEqual(resolveStopTarget({ task: 'stale-id', openSessions, tabs }), { error: 'not-found' });
  assert.deepEqual(resolveStopTarget({ task: 's-1', openSessions, tabs }), { only: 'a' });
  assert.deepEqual(resolveStopTarget({ task: 'a:2', openSessions, tabs }), { only: 'a:2' });
  assert.deepEqual(resolveStopTarget({ task: 'w1', openSessions, tabs }), { only: 'a:2' });
  assert.deepEqual(resolveStopTarget({ task: undefined, openSessions, tabs }), { error: 'not-found' });
});

test('desk start goes through the queue: delivered when idle, queued when busy, failed only when the desk cannot open', async () => {
  let busy = false;
  const sent = [];
  const queue = createCtlQueue({ attempt: (key, text, meta) => { if (busy) return 'wait'; sent.push([key, text, meta]); return 'ok'; } });
  const deps = { openDesk: async () => ({ ok: true, id: 'a:3' }), submit: (k, t, m) => queue.submit(k, t, m) };
  assert.equal(await deskStart(deps, 'a', 'm1', 'hello'), 'ok');
  assert.deepEqual(sent[0], ['a:3', 'hello', { fresh: true }]);
  busy = true;
  assert.equal(await deskStart(deps, 'a', 'm1', 'again'), 'queued');
  assert.equal(queue.pending('a:3'), 1);
  busy = false;
  assert.equal(queue.drain(), 1);
  assert.equal(sent[1][1], 'again');
  assert.equal(await deskStart({ ...deps, openDesk: async () => ({ ok: false }) }, 'a', 'm1', 'x'), 'failed');
});

test('desk start passes the phone late/delivered callbacks to the queue', async () => {
  const got = [];
  const deps = { openDesk: async () => ({ ok: true, id: 'a:3' }), submit: (k, t, m) => { got.push(m); return 'queued'; } };
  const late = () => {}, delivered = () => {};
  await deskStart(deps, 'a', 'm1', 'hi', { late, delivered });
  assert.deepEqual(got[0], { fresh: true, late, delivered });
  assert.equal(got[0].late, late);
  assert.equal(got[0].delivered, delivered);
});

test('desk start mentions a phone member send\'s attachment paths like the desktop composer', async () => {
  const got = [];
  const deps = { openDesk: async () => ({ ok: true, id: 'a:3' }), submit: (k, t) => { got.push([k, t]); return 'ok'; }, mention: (p) => `@${p}` };
  assert.equal(await deskStart(deps, 'a', 'm1', 'look', { paths: ['/u/a.png', '/u/b.pdf'] }), 'ok');
  assert.deepEqual(got[0], ['a:3', 'look @/u/a.png @/u/b.pdf']);
  await deskStart(deps, 'a', 'm1', 'plain', { paths: [] });
  await deskStart(deps, 'a', 'm1', 'plain2');
  assert.equal(got[1][1], 'plain');
  assert.equal(got[2][1], 'plain2');
});
