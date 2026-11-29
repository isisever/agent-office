'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/link-core');
const W = require('../src/link-wire');

const office = { projects: [], workers: [], delivered: 0 };
const projects = [
  { id: 'a1', name: 'alpha', engine: 'claude', group: 'Work' },
  { id: 'b1', name: 'beta', engine: 'claude', group: 'Çalışma' },
  { id: 'c1', name: 'gamma', engine: 'claude', group: 'work' },
  { id: 'd1', name: 'delta', engine: 'claude' },
];

test('snapshot carries each project group and the ordered groups with colors', () => {
  const snap = C.snapshotOf(projects, office, new Map(), { work: 'blue', 'çalışma': 'nope' });
  assert.deepStrictEqual(snap.projects.map((p) => p.group), ['Work', 'Çalışma', 'Work', undefined]);
  assert.deepStrictEqual(snap.groups, [{ name: 'Çalışma', color: '' }, { name: 'Work', color: 'blue' }]);
});

test('the controller view keeps group and groups, and drops bad colors', () => {
  const view = W.cleanCtlView({ name: 'Mac', delivered: 0, hq: { status: 'idle' },
    projects: [{ id: 'a1', name: 'alpha', engine: 'claude', status: 'idle', working: 0, sessions: 0, attention: null, group: 'Work' }],
    groups: [{ name: 'Work', color: 'teal' }, { name: 'X', color: 'neon' }, { name: '', color: 'red' }] });
  assert.strictEqual(view.projects[0].group, 'Work');
  assert.deepStrictEqual(view.groups, [{ name: 'Work', color: 'teal' }, { name: 'X', color: '' }]);
});

test('an older snapshot without group fields still cleans and has no group keys', () => {
  const snap = C.snapshotOf([{ id: 'd1', name: 'delta', engine: 'claude' }], office);
  assert.ok(!('groups' in snap));
  assert.ok(!('group' in snap.projects[0]));
  const view = W.cleanCtlView({ name: 'Mac', hq: null, projects: [{ id: 'd1', name: 'delta', engine: 'claude', status: 'idle' }] });
  assert.ok(!('groups' in view) && !('group' in view.projects[0]));
});

test('Turkish spellings of one group collapse to the canonical name; HQ and personal projects take no part', () => {
  const snap = C.snapshotOf([
    { id: 'a1', name: 'a', group: 'İş' }, { id: 'b1', name: 'b', group: 'iş' }, { id: 'c1', name: 'c', group: 'IŞIK' }, { id: 'd1', name: 'd', group: 'ışık' },
    { id: 'e1', name: 'e', group: 'Hidden', listed: false },
  ], office);
  assert.deepStrictEqual(snap.projects.map((p) => p.group), ['İş', 'İş', 'IŞIK', 'IŞIK', undefined]);
  assert.deepStrictEqual(snap.groups.map((g) => g.name), ['IŞIK', 'İş']);
});

test('an unlisted project sharing a group name with a listed one gets no group', () => {
  const snap = C.snapshotOf([{ id: 'a1', name: 'a', group: 'İş' }, { id: 'b1', name: 'b', group: 'iş', listed: false }], office);
  assert.deepStrictEqual(snap.projects.map((p) => p.group), ['İş', undefined]);
  assert.deepStrictEqual(snap.groups.map((g) => g.name), ['İş']);
});
