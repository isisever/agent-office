// A removed team member's personal workspace must not reach the phone (Office tab); members are not shown there at all.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/link-core.js');
const ST = require('../src/staff.js');

// mirrors the projects mapping main.js publishes
const published = (state) => state.projects.map((p) => ({ id: p.id, name: p.name, engine: 'claude', listed: !p.staffOwner && !p.hq, ...(p.staffOwner ? { personal: true } : {}) }));

test('removing a member: its personal workspace is no longer in the phone snapshot', () => {
  const state = {
    staff: [{ id: 's-aaaaaa', name: 'LV1Support' }, { id: 's-bbbbbb', name: 'Other' }],
    projects: [{ id: 'p1', name: 'Odoo' }, { id: 'p2', name: 'LV1Support - kisisel', staffOwner: 's-aaaaaa' }, { id: 'p3', name: 'Other - kisisel', staffOwner: 's-bbbbbb' }],
  };
  const names = (s) => s.projects.map((p) => p.name);
  assert.deepEqual(names(C.snapshotOf(published(state), { projects: [], workers: [] })), ['Odoo']);
  const after = { ...state, staff: ST.removeMember(state.staff, 's-aaaaaa') };
  assert.deepEqual(names(C.snapshotOf(published(after), { projects: [], workers: [] })), ['Odoo']);
});
