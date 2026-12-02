// v3.210 cap 'members': the phone's team picker rows and a new session started as a member.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('../src/link-wire.js');

test('ctl-members wire: request, cleaned rows, caps', () => {
  assert.ok(W.CTL_CAPS.includes('members'));
  assert.deepEqual(W.validateCtl({ t: 'ctl-members', id: 'm1', project: 'p1' }), { t: 'ctl-members', id: 'm1', project: 'p1' });
  assert.equal(W.validateCtl({ t: 'ctl-members', id: 'm1' }), null);
  assert.equal(W.validateCtl({ t: 'ctl-members', id: 'm1', project: 'p', members: Array.from({ length: 101 }, () => ({})) }), null);
  const r = W.validateCtl({ t: 'ctl-members', id: 'm1', project: 'p', members: [
    { id: 'a', name: 'Ada', role: 'x'.repeat(200), extra: 1 },
    { id: 'b', name: 'Bo' },
    { id: 'bad id', name: 'X', role: 'r' },
  ] });
  assert.equal(r.members.length, 2);
  assert.deepEqual(Object.keys(r.members[0]).sort(), ['id', 'name', 'role']);
  assert.equal(r.members[0].role.length, 60);
  assert.equal(r.members[1].role, '');
});

test('ctl-send keeps an optional member id and drops a bad one', () => {
  const base = { t: 'ctl-send', id: 's1', project: 'p', text: 'hi', fresh: true };
  assert.equal(W.validateCtl({ ...base, member: 'm7' }).member, 'm7');
  assert.equal('member' in W.validateCtl({ ...base, member: 'bad id' }), false);
  assert.equal('member' in W.validateCtl(base), false);
});

test('phoneMembers: the desktop Who? list without Me, with the role label', async () => {
  const { phoneMembers } = await import('../src/studio-team.mjs');
  const projects = [{ id: 'a', name: 'Alpha' }, { id: 'g', name: 'G', engine: 'agy' }];
  const staff = [
    { id: 'm1', name: 'Ada', projects: 'all', role: { name: 'UX Designer' } },
    { id: 'm2', name: 'Bo', projects: ['a'], role: {} },
    { id: 'm3', name: 'Cy', projects: ['zzz'], role: { name: 'Hidden' } },
  ];
  assert.deepEqual(phoneMembers(staff, 'a', projects), [{ id: 'm1', name: 'Ada', role: 'UX Designer' }, { id: 'm2', name: 'Bo', role: '' }]);
  assert.deepEqual(phoneMembers(staff, 'g', projects), []);
  assert.deepEqual(phoneMembers(staff, 'nope', projects), []);
});

test('ctl-members rows carry an optional busy flag (phoneMembers busyOf), absent without it', async () => {
  const { phoneMembers } = await import('../src/studio-team.mjs');
  const projects = [{ id: 'a', name: 'Alpha' }];
  const staff = [{ id: 'm1', name: 'Ada', projects: 'all', role: {} }, { id: 'm2', name: 'Bo', projects: 'all', role: {} }];
  const rows = phoneMembers(staff, 'a', projects, [], 'en', (pid, sid) => sid === 'm1');
  assert.deepEqual(rows.map((r) => r.busy), [true, false]);
  const r = W.validateCtl({ t: 'ctl-members', id: 'm1', project: 'a', members: [{ id: 'm1', name: 'Ada', busy: true }, { id: 'm2', name: 'Bo', busy: 'yes' }] });
  assert.equal(r.members[0].busy, true);
  assert.equal('busy' in r.members[1], false);
});
