import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveScope, projectMembers, groupByProject, sidebarTeam } from '../src/team-view.mjs';

const projects = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'hq', hq: true }, { id: 'p', staffOwner: 'm1' }];
const staff = [
  { id: 'm1', projects: ['a'] }, { id: 'm2', projects: ['a', 'b'] }, { id: 'm3', projects: 'all' },
  { id: 'm4', projects: [] }, { id: 'm5', projects: ['gone'] },
];

test('resolveScope: saved choice, project default, all without a project', () => {
  assert.equal(resolveScope(undefined, true), 'project');
  assert.equal(resolveScope('all', true), 'all');
  assert.equal(resolveScope('junk', true), 'project');
  assert.equal(resolveScope('project', false), 'all');
});

test('projectMembers: explicit and all-projects members, nobody for no project', () => {
  assert.deepEqual(projectMembers(staff, projects, 'a').map((m) => m.id), ['m1', 'm2', 'm3']);
  assert.deepEqual(projectMembers(staff, projects, 'b').map((m) => m.id), ['m2', 'm3']);
  assert.deepEqual(projectMembers(staff, projects, ''), []);
  assert.deepEqual(projectMembers(null, projects, 'a'), []);
});

test('groupByProject: project sections, everywhere, unassigned; hq and personal skipped', () => {
  const g = groupByProject(staff, projects);
  assert.deepEqual(g.map((x) => [x.kind, x.id, x.members.map((m) => m.id)]), [
    ['project', 'a', ['m1', 'm2']], ['project', 'b', ['m2']], ['everywhere', '', ['m3']], ['unassigned', '', ['m4', 'm5']],
  ]);
  assert.deepEqual(groupByProject([], projects), []);
});

test('sidebarTeam: scoped members and the total', () => {
  const s = sidebarTeam(staff, projects, 'b');
  assert.equal(s.total, 5);
  assert.deepEqual(s.members.map((m) => m.id), ['m2', 'm3']);
  assert.deepEqual(sidebarTeam(staff, projects, null).members, []);
});
