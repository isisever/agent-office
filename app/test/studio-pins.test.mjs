// Studio: pinned sessions (src/studio-pins.mjs): the stored list, pin/unpin, and each pin found in the projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPins, isPinned, togglePin, pinnedRows, PINS_MAX } from '../src/studio-pins.mjs';

test('stored pins are cleaned: no ids, duplicates and junk are dropped', () => {
  assert.deepEqual(readPins(null), []);
  assert.deepEqual(readPins('x'), []);
  assert.deepEqual(readPins([{ sessionId: 'a', projectId: 'p', title: 'A' }, { sessionId: 'a', projectId: 'q' }, { sessionId: '', projectId: 'p' }, { sessionId: 'b' }, 7]),
    [{ sessionId: 'a', projectId: 'p', title: 'A' }]);
  assert.equal(readPins(Array.from({ length: PINS_MAX + 5 }, (_, i) => ({ sessionId: `s${i}`, projectId: 'p' }))).length, PINS_MAX);
});

test('pinning puts a session on top, pinning it again unpins it', () => {
  let pins = togglePin([], { sessionId: 'a', projectId: 'p', title: 'A' });
  pins = togglePin(pins, { sessionId: 'b', projectId: 'p', title: 'B' });
  assert.deepEqual(pins.map((p) => p.sessionId), ['b', 'a']);
  assert.equal(isPinned(pins, 'a'), true);
  pins = togglePin(pins, { sessionId: 'a', projectId: 'p', title: 'A' });
  assert.deepEqual(pins.map((p) => p.sessionId), ['b']);
  assert.equal(isPinned(pins, ''), false);
  assert.deepEqual(togglePin(pins, { sessionId: '', projectId: 'p', title: '' }), pins);   // a tab without a session can't be pinned
});

test('a pin opens its running tab, else its transcript; the live title wins; a removed project is skipped', () => {
  const projects = [
    { id: 'p', name: 'Shop', running: [{ n: 2, sessionId: 'a', title: 'Renamed', at: 5 }], recent: [{ sessionId: 'b', title: 'Old', at: 3 }] },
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
  assert.deepEqual(pinnedRows([{ sessionId: 'e', projectId: 'q', title: '' }], projects, { untitled: 'Untitled' })[0].title, 'Untitled');
});

test('a typed filter keeps pins whose title or project match', () => {
  const projects = [{ id: 'p', name: 'Shop', running: [], recent: [{ sessionId: 'a', title: 'Fix login', at: 1 }, { sessionId: 'b', title: 'Docs', at: 2 }] }];
  const pins = [{ sessionId: 'a', projectId: 'p', title: '' }, { sessionId: 'b', projectId: 'p', title: '' }];
  assert.deepEqual(pinnedRows(pins, projects, { query: 'LOGIN' }).map((r) => r.pin.sessionId), ['a']);
  assert.equal(pinnedRows(pins, projects, { query: 'shop' }).length, 2);
});
