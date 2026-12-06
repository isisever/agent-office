// Studio: pinned sessions. State side (src/pins.js, persisted through projects.js) and the sidebar rows (src/studio-pins.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { isPinned, pinnedRows } from '../src/studio-pins.mjs';

const require = createRequire(import.meta.url);
const PIN = require('../src/pins.js');
const P = require('../src/projects.js');

const mk = () => ({ projects: [{ id: 'p', name: 'Shop', dir: '/a' }, { id: 'q', name: 'Blog', dir: '/b' }, { id: 'h', name: 'HQ', dir: '/h', hq: true }] });

test('stored session pins are cleaned: no ids, duplicates and junk are dropped', () => {
  assert.deepEqual(PIN.cleanSessionPins(null), []);
  assert.deepEqual(PIN.cleanSessionPins([{ sessionId: 'a', projectId: 'p', title: 'A' }, { sessionId: 'a', projectId: 'q' }, { sessionId: '', projectId: 'p' }, { sessionId: 'b' }, 7]),
    [{ sessionId: 'a', projectId: 'p', title: 'A' }]);
  assert.equal(PIN.cleanSessionPins(Array.from({ length: PIN.SESSION_PINS_MAX + 5 }, (_, i) => ({ sessionId: `s${i}`, projectId: 'p' }))).length, PIN.SESSION_PINS_MAX);
});

test('pinning puts a session on top, unpinning removes it, unknown projects are refused', () => {
  let s = PIN.setSessionPin(mk(), { sessionId: 'a', projectId: 'p', title: 'A' }, true);
  s = PIN.setSessionPin(s, { sessionId: 'b', projectId: 'q', title: 'B' }, true);
  assert.deepEqual(s.sessionPins.map((p) => p.sessionId), ['b', 'a']);
  assert.equal(isPinned(s.sessionPins, 'a'), true);
  assert.equal(PIN.setSessionPin(s, { sessionId: 'a', projectId: 'p', title: 'A' }, true), s);   // already pinned: no change
  assert.equal(PIN.setSessionPin(s, { sessionId: 'c', projectId: 'gone', title: '' }, true), s);
  assert.equal(PIN.setSessionPin(s, { sessionId: 'c', projectId: 'h', title: '' }, true), s);   // HQ is not listed
  assert.equal(PIN.setSessionPin(s, { sessionId: '', projectId: 'p', title: '' }, true), s);
  s = PIN.setSessionPin(s, { sessionId: 'a', projectId: 'p' }, false);
  assert.deepEqual(s.sessionPins.map((p) => p.sessionId), ['b']);
});

test('session pins persist, are pruned with their project, and the last unpin clears the file key', () => {
  let s = PIN.setSessionPin(mk(), { sessionId: 'a', projectId: 'p', title: 'A' }, true);
  const file = JSON.parse(JSON.stringify(P.stateFile({}, s)));
  assert.deepEqual(P.normalizeState(file, {}).sessionPins, [{ sessionId: 'a', projectId: 'p', title: 'A' }]);
  assert.equal(PIN.pruneSessionPins({ ...s, projects: s.projects.filter((p) => p.id !== 'p') }).sessionPins, undefined);
  s = PIN.setSessionPin(s, { sessionId: 'a' }, false);
  assert.equal(s.sessionPins, undefined);
  const cleared = JSON.parse(JSON.stringify(P.stateFile({ sessionPins: [{ sessionId: 'a', projectId: 'p' }] }, s)));
  assert.equal(cleared.sessionPins, undefined);
  assert.equal(P.normalizeState(cleared, {}).sessionPins, undefined);
});

test('a pin opens its running tab, else its transcript; the live title wins; a removed project is skipped', () => {
  const projects = [
    { id: 'p', name: 'Shop', running: [{ n: 2, sessionId: 'a', title: 'Renamed', at: 5, ptyId: 'p#2' }], recent: [{ sessionId: 'b', title: 'Old', at: 3 }] },
    { id: 'q', name: 'Blog', running: [], recent: [] },
  ];
  const pins = [
    { sessionId: 'a', projectId: 'p', title: 'First' },
    { sessionId: 'b', projectId: 'p', title: 'Saved' },
    { sessionId: 'c', projectId: 'q', title: 'Gone from the list' },
    { sessionId: 'd', projectId: 'removed', title: 'X' },
  ];
  const rows = pinnedRows(pins, projects, { untitled: 'Untitled' });
  assert.deepEqual(rows.map((r) => [r.title, r.projectName, r.ref, r.running]), [
    ['Renamed', 'Shop', { n: 2 }, true],
    ['Old', 'Shop', { sessionId: 'b' }, false],
    ['Gone from the list', 'Blog', { sessionId: 'c' }, false],
  ]);
  assert.equal(pinnedRows([{ sessionId: 'e', projectId: 'q', title: '' }], projects, { untitled: 'Untitled' })[0].title, 'Untitled');
  assert.deepEqual(pinnedRows(undefined, projects), []);
});

test('a typed filter keeps pins whose title or project match', () => {
  const projects = [{ id: 'p', name: 'Shop', running: [], recent: [{ sessionId: 'a', title: 'Fix login', at: 1 }, { sessionId: 'b', title: 'Docs', at: 2 }] }];
  const pins = [{ sessionId: 'a', projectId: 'p', title: '' }, { sessionId: 'b', projectId: 'p', title: '' }];
  assert.deepEqual(pinnedRows(pins, projects, { query: 'LOGIN' }).map((r) => r.pin.sessionId), ['a']);
  assert.equal(pinnedRows(pins, projects, { query: 'shop' }).length, 2);
});

test('studio.js: session pins share the Pinned section, use the sessionRow guard and warn when a pin cannot be opened', () => {
  const src = readFileSync(new URL('../renderer/studio.js', import.meta.url), 'utf8');
  assert.match(src, /!rview\?\.active\(\) && !wview\?\.active\(\);\s*\n\s*return el\('div', \{ class: `st-row st-session st-pinned/);
  assert.match(src, /studio\.pinGone/);
  assert.equal((src.match(/studio\.pinned'/g) || []).length, 1, 'one Pinned header');
  assert.doesNotMatch(src, /localStorage[^\n]*pinned/);
});

test('invalid entries are rejected: non-string ids, bad session ids, long project ids', () => {
  const s = mk();
  for (const bad of [{ sessionId: 5, projectId: 'p' }, { sessionId: 'a', projectId: 7 }, { sessionId: 'a b/../', projectId: 'p' }, { sessionId: '-x', projectId: 'p' }]) {
    assert.equal(PIN.setSessionPin(s, bad, true), s);
  }
  assert.deepEqual(PIN.cleanSessionPins([{ sessionId: 'a b', projectId: 'p' }, { sessionId: 'a', projectId: 'x'.repeat(101) }, { sessionId: 'a', projectId: 'x'.repeat(100) }]).length, 1);
});

test('removing a project prunes its session pins', () => {
  let s = PIN.setSessionPin(mk(), { sessionId: 'a', projectId: 'p', title: 'A' }, true);
  s = PIN.setSessionPin(s, { sessionId: 'b', projectId: 'q', title: 'B' }, true);
  s = { ...s, activeId: 'p' };
  const after = P.removeProject(s, 'p');
  assert.deepEqual(after.sessionPins.map((p) => p.sessionId), ['b']);
  assert.equal(P.removeProject(P.removeProject(s, 'p'), 'q').sessionPins, undefined);
});

test('main: a session already in the requested pin state is ok, an unknown or staff project is refused', () => {
  const src = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(src, /studio:setSessionPin[\s\S]{0,900}return \{ ok: Boolean\(pin\) \? has : !has \}/);
});
