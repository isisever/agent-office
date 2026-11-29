// Contract v3.153: remote machines' projects in Studio's Projects list (pure logic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remoteGroup, remoteGroups, remoteState, localActionAllowed, machineTag } from '../src/studio-remote.mjs';

const row = (o = {}) => ({ key: 'pubA:p1', pub: 'pubA', id: 'p1', name: 'Alpha', machine: 'Mac mini', online: true, state: 'running', status: 'working', engine: 'claude', buttons: ['sleep', 'stop'], asOf: 5, ...o });

test('an online claude project can be viewed and sent to, with its manage buttons', () => {
  const g = remoteGroup(row());
  assert.equal(g.remote, true);
  assert.equal(g.id, 'pubA:p1');
  assert.equal(g.projectId, 'p1');
  assert.deepEqual([g.canView, g.canSend, g.dim], [true, true, false]);
  assert.deepEqual(g.buttons, ['sleep', 'stop']);
  assert.equal(machineTag(g), 'Mac mini');
});

test('an offline machine keeps its rows dimmed with last-known data and no actions', () => {
  const g = remoteGroup(row({ online: false, buttons: ['start'] }));
  assert.deepEqual([g.dim, g.canView, g.canSend, g.buttons, g.name, g.status], [true, false, false, [], 'Alpha', 'working']);
  assert.equal(remoteState(g), '');
});

test('a non-claude project is shown but neither viewed nor sent to', () => {
  const g = remoteGroup(row({ engine: 'codex' }));
  assert.deepEqual([g.canView, g.canSend], [false, false]);
});

test('state follows state and status', () => {
  assert.equal(remoteState(remoteGroup(row())), 'working');
  assert.equal(remoteState(remoteGroup(row({ status: 'waiting' }))), 'needs');
  assert.equal(remoteState(remoteGroup(row({ status: 'approval' }))), 'needs');
  assert.equal(remoteState(remoteGroup(row({ online: false, status: 'approval' }))), '');
  assert.equal(remoteState(remoteGroup(row({ state: 'asleep', status: '' }))), 'asleep');
  assert.equal(remoteState(remoteGroup(row({ state: 'stopped', status: 'working' }))), '');
  assert.equal(remoteState(remoteGroup(row({ status: 'idle' }))), '');
});

test('rows are sorted by machine then name and filtered by project, machine or account', () => {
  const rows = [row({ key: 'b:1', pub: 'b', id: '1', name: 'Zed', machine: 'B' }), row({ key: 'a:2', pub: 'a', id: '2', name: 'Beta', machine: 'A', account: 'Work' }),
    row({ key: 'a:1', pub: 'a', id: '1', name: 'Alpha', machine: 'A' })];
  assert.deepEqual(remoteGroups(rows).map((g) => g.id), ['a:1', 'a:2', 'b:1']);
  assert.deepEqual(remoteGroups(rows, 'zed').map((g) => g.id), ['b:1']);
  assert.deepEqual(remoteGroups(rows, 'work').map((g) => g.id), ['a:2']);
  assert.deepEqual(remoteGroups(rows, 'B').map((g) => g.id), ['a:2', 'b:1']);
});

test('malformed rows are dropped; local-only actions are never allowed on remote rows', () => {
  assert.deepEqual(remoteGroups([null, {}, { key: 'x' }, 'str']), []);
  assert.equal(remoteGroups(null).length, 0);
  assert.equal(localActionAllowed(remoteGroup(row())), false);
  assert.equal(localActionAllowed({ id: 'local' }), true);
});

test('rowOpButtons maps allowed ops to icons and drops unknown ones', async () => {
  const { rowOpButtons } = await import('../src/studio-remote.mjs');
  assert.deepEqual(rowOpButtons({ buttons: ['sleep', 'bogus', 'restart', 'stop'] }).map((b) => [b.op, b.icon]), [['sleep', 'moon'], ['restart', 'restart'], ['stop', 'stop']]);
  assert.deepEqual(rowOpButtons({}), []);
  assert.equal(rowOpButtons({ buttons: ['start'] })[0].key, 'machines.op.start');
});

test('remote sessions: tabs become session rows; a peer without tabs keeps the count-only view', async () => {
  const { remoteSessions } = await import('../src/studio-remote.mjs');
  const g = remoteGroup(row({ tabs: [{ sid: 's1', label: 'Main', status: 'working' }, { sid: 's2', label: '#2', status: 'approval' }, { label: 'no sid' }] }));
  assert.equal(g.running.length, 2);
  assert.deepEqual([g.running[0].busy, g.running[1].waiting, g.running[0].remoteSid], [true, true, 's1']);
  assert.deepEqual(remoteGroup(row()).running, []);
  assert.deepEqual(remoteSessions('nope'), []);
});
