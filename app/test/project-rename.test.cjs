// Project rename (v3.200): src/projects.js renameProject / cleanName — the label changes, never the folder.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/projects.js');

const base = () => ({ activeId: 'a', projects: [{ id: 'a', name: 'pii-scanner', dir: '/work/pii-scanner', group: 'ERP' }, { id: 'b', name: 'other', dir: '/work/other' }] });

test('rename: only the label changes, dir/id/group stay', () => {
  const s = base();
  const next = P.renameProject(s, 'a', '  PII  ');
  assert.equal(next.projects[0].name, 'PII');
  assert.equal(next.projects[0].dir, '/work/pii-scanner');
  assert.equal(next.projects[0].group, 'ERP');
  assert.equal(next.projects[1], s.projects[1]);
  assert.equal(s.projects[0].name, 'pii-scanner', 'the input state is not mutated');
});

test('rename: empty, blank, non-string and too long names are refused (same state back)', () => {
  const s = base();
  for (const bad of ['', '   ', '\n\t', null, undefined, 5, 'x'.repeat(81)]) assert.equal(P.renameProject(s, 'a', bad), s);
  assert.equal(P.renameProject(s, 'a', 'x'.repeat(80)).projects[0].name.length, 80);
});

test('rename: unknown id is a no-op; control characters collapse to one line', () => {
  const s = base();
  assert.equal(P.renameProject(s, 'zzz', 'Name'), s);
  assert.equal(P.renameProject(s, 'a', 'My\n  project').projects[0].name, 'My project');
});
