'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../src/link-wire.js');
const C = require('../src/link-core.js');

test('the desktop advertises the close, closed-rows and pins caps', () => {
  for (const c of ['sess-close-op', 'closed-rows', 'pins']) assert.ok(W.CTL_CAPS.includes(c), c);
  assert.ok(W.CTL_ACK_OPS.includes('close'));
});

test('ctl-close keeps only ids and drops malformed frames', () => {
  assert.deepEqual(W.validateCtl({ t: 'ctl-close', id: 'a1', project: 'p1', sid: 's-1', extra: 1 }), { t: 'ctl-close', id: 'a1', project: 'p1', sid: 's-1' });
  assert.equal(W.validateCtl({ t: 'ctl-close', id: 'a1', project: 'p1' }), null);
  assert.equal(W.validateCtl({ t: 'ctl-close', id: 'a1', sid: 's-1' }), null);
  assert.equal(W.validateCtl({ t: 'ctl-close', id: 'a1', project: 'p1', sid: 'bad sid!' }), null);
});

test('ctl-ack for the close op is valid', () => {
  assert.ok(W.validateCtl({ t: 'ctl-ack', id: 'a1', op: 'close', status: 'done' }));
});

test('a closed session row survives the wire and is never running', () => {
  const p = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', proj: { id: 'p1', name: 'P', engine: 'claude', status: 'idle', sessions: [
    { sid: 's1', title: 'Open', at: 5, running: true, main: true },
    { sid: 's2', title: 'Old one', at: 3, running: true, main: false, closed: true },
  ], closedCount: 3 }, closedCount: 3 });
  const [open, closed] = p.proj.sessions;
  assert.equal(open.closed, undefined);
  assert.equal(open.running, true);
  assert.equal(closed.closed, true);
  assert.equal(closed.running, false);
  assert.equal(p.proj.closedCount, 3);
});

test('pin order travels in the project list and is omitted for unpinned projects', () => {
  const view = W.cleanCtlView({ name: 'Mac', projects: [
    { id: 'p1', name: 'A', engine: 'claude', status: 'idle', working: 0, sessions: 0, attention: null, pin: 2 },
    { id: 'p2', name: 'B', engine: 'claude', status: 'idle', working: 0, sessions: 0, attention: null, pin: 0 },
  ], hq: null });
  assert.equal(view.projects[0].pin, 2);
  assert.equal('pin' in view.projects[1], false);
});

test('snapshotOf carries the pin position through', () => {
  const snap = C.snapshotOf([{ id: 'p1', name: 'A', pin: 1 }, { id: 'p2', name: 'B', pin: 0 }], { projects: [], workers: [], delivered: 0 });
  assert.equal(snap.projects.find((p) => p.id === 'p1').pin, 1);
  assert.equal('pin' in snap.projects.find((p) => p.id === 'p2'), false);
});
