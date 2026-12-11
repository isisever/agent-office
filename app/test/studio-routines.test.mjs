// Studio Routines entry: opens the routines page (list + New routine) in the board area, since Studio has no Office sidebar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('Studio Routines row opens the routines page, not the plain board', () => {
  assert.match(rd('../renderer/studio.js'), /openBoard\('routines'\) \}, icon\('clock'\)/);
  assert.match(rd('../renderer/app.js'), /tab === 'reports' \|\| tab === 'routines' \|\| tab === 'meetings' \? tab : 'board'/);
});

test('hq-board renders the shared routine rows (with New routine) on a routines page', () => {
  const src = rd('../renderer/hq-board.js');
  assert.match(src, /function routineRows\(/);
  assert.match(src, /rtPage = tab === 'routines'/);
  assert.match(src, /if \(rtPage && api\.routines\) \{ renderRoutinesPage\(\); return; \}/);
  const page = src.slice(src.indexOf('function renderRoutinesPage'));
  assert.ok(page.slice(0, 400).includes('routineRows('));
  assert.match(src, /onclick: \(\) => openRoutine\('new'\)/);
});
