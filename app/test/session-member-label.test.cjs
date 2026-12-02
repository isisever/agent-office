'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const CTLS = require('../src/ctl-sessions.js');
const S = require('../src/studio.js');

test('phone rows: a desk session carries staff and role, a plain one neither', () => {
  const open = [{ sid: 'a', title: 'plain', main: true }, { sid: 'b', title: 'desk', staff: 'Dedektor', role: 'Detective' }, { sid: 'c', title: 'noRole', staff: 'Ada', role: '' }];
  const rows = CTLS.openSessionRows(open);
  const by = Object.fromEntries(rows.map((r) => [r.sid, r]));
  assert.ok(!('staff' in by.a) && !('role' in by.a));
  assert.equal(by.b.staff, 'Dedektor'); assert.equal(by.b.role, 'Detective');
  assert.equal(by.c.staff, 'Ada'); assert.ok(!('role' in by.c));
});

test('phone rows: sleeping rows carry the member too', () => {
  const info = new Map([['s1', { title: 'T', at: 5 }]]);
  const [row] = CTLS.sleepingRows([{ sid: 's1', staff: 'Ada', role: 'Dev' }], info);
  assert.equal(row.staff, 'Ada'); assert.equal(row.role, 'Dev');
});

test('studio recent entries keep the member id and listSessions names the member', () => {
  const kept = S.normalizeRecent([{ projectId: 'p', sessionId: '11111111-1111-4111-8111-111111111111', title: 't', at: 1, staffId: 'm1' }], ['p']);
  assert.equal(kept[0].staffId, 'm1');
  const projects = [{ id: 'p', name: 'P', dir: '/w', tabs: [{ n: 2, staffId: 'm1' }] }];
  const memberOf = (id) => (id === 'm1' ? { staff: 'Ada', role: 'Dev' } : {});
  const out = S.listSessions({ projects, status: [], recent: kept, staff: [{ id: 'm1', name: 'Ada' }], memberOf });
  assert.equal(out[0].running[1].staff, 'Ada'); assert.equal(out[0].running[1].role, 'Dev');
  assert.equal(out[0].recent[0].staff, 'Ada'); assert.equal(out[0].recent[0].role, 'Dev');
  assert.ok(!('staff' in out[0].running[0]));
});

test('closedEntry keeps the desk member id', () => {
  const e = S.closedEntry({ project: { id: 'p', dir: '/w' }, tab: { n: 2, staffId: 'm1' }, sessionId: 'x', now: 1 });
  assert.equal(e.staffId, 'm1');
});

test('main.js feeds the member into the phone rows', () => {
  const src = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const fn = src.slice(src.indexOf('function ctlProjSessions'), src.indexOf("ipcMain.handle('chat:sessions'"));
  assert.ok((fn.match(/memberRowFields\(/g) || []).length >= 3);
});

test('listSessions emits no staff/role for an unknown or deleted staffId', () => {
  const kept = S.normalizeRecent([{ projectId: 'p', sessionId: '22222222-2222-4222-8222-222222222222', title: 't', at: 1, staffId: 'gone' }], ['p']);
  const projects = [{ id: 'p', name: 'P', dir: '/w', tabs: [{ n: 2, staffId: 'gone' }] }];
  const out = S.listSessions({ projects, status: [], recent: kept, staff: [], memberOf: () => ({}) });
  for (const r of [out[0].running[1], out[0].recent[0]]) { assert.ok(!('staff' in r)); assert.ok(!('role' in r)); }
});
