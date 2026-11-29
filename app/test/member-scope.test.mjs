// Regression: a member scoped to one project must not show up in other projects' surfaces (office strip, classic
// office, roster files). Members with projects 'all' stay everywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { staffInScope, projectTeam } from '../src/studio-team.mjs';

const require = createRequire(import.meta.url);
const ST = require('../src/staff.js');

const projects = [{ id: 'bozkurt', name: 'Bozkurt' }, { id: 'other', name: 'Other' }, { id: 'hq', hq: true }, { id: 'own', staffOwner: 's-000003' }];
const staff = [
  { id: 's-000001', name: 'Bozkurt Proje Muduru', role: { name: 'Bozkurt-BF Proje Uzmani' }, projects: ['bozkurt'] },
  { id: 's-000002', name: 'Everywhere', role: { name: 'QA' }, projects: 'all' },
  { id: 's-000003', name: 'Nowhere', role: { name: 'R' }, projects: [] },
];

test('staffInScope: a project-scoped member is drawn only in its project', () => {
  assert.deepEqual(staffInScope(staff, projects, 'bozkurt').map((m) => m.name), ['Bozkurt Proje Muduru', 'Everywhere']);
  assert.deepEqual(staffInScope(staff, projects, 'other').map((m) => m.name), ['Everywhere']);
  assert.deepEqual(staffInScope(staff, projects).map((m) => m.name), ['Bozkurt Proje Muduru', 'Everywhere'], 'classic office: any allowed project');
});

test('projectTeam (Studio strip) and the roster agree with the scope', () => {
  assert.deepEqual(projectTeam({ staff, projects }, 'other').map((m) => m.name), ['Everywhere']);
  const r = ST.teamRoster(staff, [], { id: 'other' }, '/ud', (...a) => a.join('/'));
  assert.deepEqual(r.members.map((m) => m.name), ['Everywhere']);
});

test('projectRosterFiles: the stale roster and member files of one project, nothing else', () => {
  const names = ['roster-other.json', 'member-other-s-000001.json', 'member-bozkurt-s-000001.json', 'roster-bozkurt.json', 'x.txt'];
  assert.deepEqual(ST.projectRosterFiles(names, 'other'), ['roster-other.json', 'member-other-s-000001.json']);
});
