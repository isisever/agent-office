import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { studioSections } from '../src/studio-order.mjs';
import { remoteGroups } from '../src/studio-remote.mjs';

const require = createRequire(import.meta.url);
const P = require('../src/projects.js');
const GC = require('../src/group-colors.js');

const PUB = 'a'.repeat(64);
const PUB2 = 'b'.repeat(64);
const K1 = `${PUB}:p1`;
const K2 = `${PUB2}:p1`;
const base = () => ({ projects: [{ id: 'a', dir: '/a', group: 'Work' }], accounts: [], activeId: 'a' });

test('setRemoteGroup keys by machine id + project id; same project id on two machines stays separate', () => {
  const s = P.setRemoteGroup(P.setRemoteGroup(base(), K1, 'Work'), K2, 'Play');
  assert.deepEqual(s.remoteGroups, { [K1]: 'Work', [K2]: 'Play' });
});
test('setRemoteGroup ignores a display-name style key and clears with an empty group', () => {
  const s0 = base();
  assert.equal(P.setRemoteGroup(s0, 'My Mac:p1', 'Work'), s0);
  const s1 = P.setRemoteGroup(s0, K1, '  Work  ');
  assert.equal(s1.remoteGroups[K1], 'Work');
  assert.equal(P.setRemoteGroup(s1, K1, '').remoteGroups, undefined);
});
test('remoteGroups survive normalizeState; malformed entries are dropped', () => {
  const raw = { ...base(), remoteGroups: { [K1]: 'Work', 'Laptop:p1': 'Work', [K2]: '' , [`${PUB}:p2`]: 7 } };
  const n = P.normalizeState(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(n.remoteGroups, { [K1]: 'Work' });
  assert.equal(P.normalizeState(base()).remoteGroups, undefined);
});
test('renameGroup carries remote members and the color along', () => {
  const s0 = { ...P.setRemoteGroup(base(), K1, 'Work'), groupColors: { work: 'teal' } };
  const s1 = P.renameGroup(s0, 'work', 'Office');
  assert.equal(s1.projects[0].group, 'Office');
  assert.deepEqual(s1.remoteGroups, { [K1]: 'Office' });
  assert.deepEqual(s1.groupColors, { office: 'teal' });
});
test('ungrouping a group (rename to empty) ungroups its remote members and drops the color', () => {
  const s0 = { ...P.setRemoteGroup(base(), K1, 'Work'), groupColors: { work: 'teal' } };
  const s1 = P.renameGroup(s0, 'Work', '');
  assert.equal(s1.remoteGroups, undefined);
  assert.equal(s1.groupColors, undefined);
});
test('a group with only remote members keeps its color; renaming into an existing group merges', () => {
  const s0 = { projects: [], accounts: [], activeId: null, groupColors: { work: 'blue' }, remoteGroups: { [K1]: 'Work' } };
  assert.deepEqual(GC.pruneGroupColors(s0).groupColors, { work: 'blue' });
  const s1 = P.setRemoteGroup({ ...base(), remoteGroups: { [K1]: 'Play' } }, K2, 'Work');
  const s2 = P.renameGroup(s1, 'Play', 'Work');
  assert.deepEqual(s2.remoteGroups, { [K1]: 'Work', [K2]: 'Work' });
});
test('moving the last remote member out drops the group color', () => {
  const s0 = { projects: [], accounts: [], activeId: null, groupColors: { work: 'blue' }, remoteGroups: { [K1]: 'Work' } };
  assert.equal(P.setRemoteGroup(s0, K1, '').groupColors, undefined);
});
test('remote rows carry the group and land in the group section with its color', () => {
  const row = { key: K1, pub: PUB, id: 'p1', name: 'Site', machine: 'Mac', online: false, group: 'Work' };
  const rows = remoteGroups([row, { ...row, key: K2, pub: PUB2, group: '' }]);
  assert.equal(rows.find((r) => r.key === K1)?.group, 'Work');
  const secs = studioSections([{ id: 'a', group: 'Work' }, ...rows.filter((r) => r.group)], { work: 'teal' });
  assert.equal(secs.length, 1);
  assert.equal(secs[0].color, 'teal');
  assert.equal(secs[0].items.length, 2);
  assert.equal(rows.find((r) => r.key === K1)?.dim, true);
});

test('stateFile: an emptied remoteGroups / groupColors does not come back from the previous file', () => {
  const prev = { ...P.setRemoteGroup(base(), K1, 'Solo'), groupColors: { solo: 'red' } };
  prev.groupColors = { solo: 'red' };
  const file = P.stateFile(JSON.parse(JSON.stringify(prev)), P.setRemoteGroup(prev, K1, ''));
  assert.equal(JSON.parse(JSON.stringify(file)).remoteGroups, undefined);
  assert.equal(JSON.parse(JSON.stringify(file)).groupColors, undefined);
  const only = { projects: [], accounts: [], activeId: null, groupColors: { work: 'blue' }, remoteGroups: { [K1]: 'Work' } };
  const f2 = JSON.parse(JSON.stringify(P.stateFile(JSON.parse(JSON.stringify(only)), P.renameGroup(only, 'Work', ''))));
  assert.equal(f2.remoteGroups, undefined);
  assert.equal(f2.groupColors, undefined);
});
test('dropMachineGroups (forget) drops only that machine and orphaned colors; an unrelated state is untouched', () => {
  const s0 = { ...base(), groupColors: { play: 'blue', work: 'red' }, remoteGroups: { [K1]: 'Work', [K2]: 'Play' } };
  const s1 = P.dropMachineGroups(s0, PUB2);
  assert.deepEqual(s1.remoteGroups, { [K1]: 'Work' });
  assert.deepEqual(s1.groupColors, { work: 'red' });
  assert.equal(P.dropMachineGroups(s0, 'c'.repeat(64)), s0);
  assert.equal(P.dropMachineGroups(s1, PUB).remoteGroups, undefined);
});
test('updatePeerCache never touches memberships (no pruning by device list in main.js)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('function updatePeerCache'), src.indexOf('const hqSettings'));
  assert.ok(!/remoteGroups|dropMachineGroups|pruneRemoteGroups/.test(body));
  assert.ok(/onForget: \(id\) => \{ const next = P\.dropMachineGroups/.test(src));
});
