// Pinned projects: the state side (src/pins.js, persisted through projects.js) and the sidebar split (pinSections).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pinSections } from '../src/studio-order.mjs';

const require = createRequire(import.meta.url);
const PIN = require('../src/pins.js');
const P = require('../src/projects.js');

const mk = () => ({
  projects: [
    { id: 'a', name: 'A', dir: '/tmp/a', accountId: 'default', group: 'MY' },
    { id: 'b', name: 'B', dir: '/tmp/b', accountId: 'default', group: 'MY' },
    { id: 'c', name: 'C', dir: '/tmp/c', accountId: 'default', group: 'TAVUK' },
    { id: 's', name: 'S', dir: '/tmp/s', accountId: 'default', staffOwner: 'x' },
  ],
  accounts: [], activeId: 'a',
});

test('pin keeps pin order, newest last, and unpin removes', () => {
  let s = PIN.setPinned(mk(), 'c', true);
  s = PIN.setPinned(s, 'a', true);
  assert.deepEqual(s.pinned, ['c', 'a']);
  s = PIN.setPinned(s, 'c', false);
  assert.deepEqual(s.pinned, ['a']);
  s = PIN.setPinned(s, 'a', false);
  assert.equal('pinned' in s, false);   // empty list is omitted
});

test('pin is idempotent and refuses unknown or personal projects', () => {
  const s = PIN.setPinned(mk(), 'a', true);
  assert.equal(PIN.setPinned(s, 'a', true), s);
  assert.equal(PIN.setPinned(s, 'zzz', true), s);
  assert.equal(PIN.setPinned(s, 's', true), s);
  assert.equal(PIN.setPinned(mk(), 'a', false).pinned, undefined);
});

test('removing a project drops its pin', () => {
  const s = P.removeProject(PIN.setPinned(PIN.setPinned(mk(), 'a', true), 'b', true), 'a');
  assert.deepEqual(s.pinned, ['b']);
});

test('pins persist through the state cleaner and are pruned of stale ids', () => {
  const raw = { ...mk(), pinned: ['b', 'gone', 'b', 7, 'a'] };
  const loaded = P.normalizeState ? P.normalizeState(raw) : null;
  if (loaded) assert.deepEqual(loaded.pinned, ['b', 'a']);
  assert.deepEqual(PIN.prunePinned(raw).pinned, ['b', 'a']);
});

test('a pinned project is shown once, in a leading section, out of its group', () => {
  const items = mk().projects.slice(0, 3);
  const sec = pinSections(items, ['c', 'a']);
  assert.equal(sec[0].pinned, true);
  assert.deepEqual(sec[0].items.map((x) => x.id), ['c', 'a']);
  const all = sec.flatMap((x) => x.items.map((i) => i.id));
  assert.deepEqual([...all].sort(), ['a', 'b', 'c']);
  assert.deepEqual(sec.slice(1).map((x) => [x.name, x.items.map((i) => i.id)]), [['MY', ['b']], ['TAVUK', []]]);
  assert.deepEqual(pinSections(items, []).map((x) => x.name), ['MY', 'TAVUK']);
});

test('a fully pinned group keeps its heading, empty body, full count', () => {
  const items = mk().projects.slice(0, 3);
  const sec = pinSections(items, ['c']);   // TAVUK has only c
  const g = sec.find((x) => x.name === 'TAVUK');
  assert.deepEqual([g.items.length, g.total], [0, 1]);
  const my = sec.find((x) => x.name === 'MY');
  assert.deepEqual([my.items.length, my.total], [2, 2]);
  assert.equal(pinSections(items, ['a', 'b']).find((x) => x.name === 'MY').total, 2);
});

test('stateFile: last unpin removes pinned from the saved file and it does not return on reload', () => {
  const prevFile = { ...mk(), pinned: ['a'] };
  let s = P.normalizeState(prevFile);
  assert.deepEqual(s.pinned, ['a']);
  s = PIN.setPinned(s, 'a', false);
  const saved = JSON.parse(JSON.stringify(P.stateFile(prevFile, s)));   // JSON drops undefined, like the file write
  assert.equal('pinned' in saved, false);
  assert.equal('pinned' in P.normalizeState(saved), false);
});

test('unpin: the project leaves Pinned, returns to its own group, and stays out across a save and reload', () => {
  let s = PIN.setPinned(PIN.setPinned(mk(), 'a', true), 'c', true);
  s = PIN.setPinned(s, 'a', false);
  const secs = pinSections(s.projects.filter((p) => !p.staffOwner), s.pinned || []);
  assert.deepEqual(secs.find((x) => x.pinned).items.map((p) => p.id), ['c']);
  assert.deepEqual(secs.find((x) => x.name === 'MY').items.map((p) => p.id), ['a', 'b']);
  // last unpin: the key is omitted, and the state file must not bring the old list back
  s = PIN.setPinned(s, 'c', false);
  const file = P.stateFile({ pinned: ['a', 'c'] }, s);
  assert.equal(JSON.parse(JSON.stringify(file)).pinned, undefined);
  assert.equal(P.normalizeState(JSON.parse(JSON.stringify(file)), {}).pinned, undefined);
  assert.equal(pinSections(s.projects.filter((p) => !p.staffOwner), file.pinned || []).some((x) => x.pinned), false);
});

test('studio.js: Pinned rows get the project menu (the only Unpin entry point)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../renderer/studio.js', import.meta.url), 'utf8');
  assert.match(src, /withMenu\(groupEl\(g, tags, ''\), g\)/);
  assert.match(src, /function withDrag[\s\S]{0,300}withMenu\(node, g\)/);
});
