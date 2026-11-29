import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { GROUP_COLORS, groupKey, trackNeedsFade } from '../src/project-groups.mjs';
import { studioSections } from '../src/studio-order.mjs';

const require = createRequire(import.meta.url);
const GC = require('../src/group-colors.js');
const P = require('../src/projects.js');

test('the renderer and state color id lists agree', () => assert.deepEqual([...GROUP_COLORS], [...GC.GROUP_COLORS]));
test('setGroupColor sets, replaces, clears; unknown ids clear', () => {
  const s0 = { projects: [{ id: 'a', group: 'Work' }] };
  const s1 = GC.setGroupColor(s0, 'Work', 'blue');
  assert.equal(GC.colorOf(s1, 'work'), 'blue');
  assert.equal(GC.setGroupColor(s1, 'Work', 'nope').groupColors, undefined);
  assert.equal(GC.setGroupColor(s0, 'Work', ''), s0);
});
test('renameGroup keeps the color; ungroup, last project leaving and removal drop it', () => {
  const base = { projects: [{ id: 'a', dir: '/a', group: 'Work' }, { id: 'b', dir: '/b' }], groupColors: { work: 'teal' } };
  assert.deepEqual(P.renameGroup(base, 'Work', 'Office').groupColors, { office: 'teal' });
  assert.equal(P.renameGroup(base, 'Work', '').groupColors, undefined);
  assert.equal(P.setGroup(base, 'a', '').groupColors, undefined);
  assert.equal(P.removeProject(base, 'a').groupColors, undefined);
});
test('normalizeState keeps valid colors of existing groups only', () => {
  const raw = { projects: [{ dir: '/a', group: 'Work' }], groupColors: { work: 'green', old: 'red', bad: 'x' } };
  assert.deepEqual(P.normalizeState(raw).groupColors, { work: 'green' });
});
test('studioSections carries the group color', () => {
  assert.deepEqual(studioSections([{ group: 'Work' }, { group: '' }], { work: 'blue' }).map((x) => [x.name, x.color]), [['', ''], ['Work', 'blue']]);
});
test('trackNeedsFade: fresh only on first sight', () => {
  let r = trackNeedsFade(new Map(), ['a'], 1000);
  assert.deepEqual([...r.fresh], ['a']);
  r = trackNeedsFade(r.seen, ['a'], 5000);
  assert.equal(r.fresh.size, 0);
  r = trackNeedsFade(trackNeedsFade(r.seen, [], 6000).seen, ['a'], 7000);
  assert.deepEqual([...r.fresh], ['a']);
});
test('groupKey is Turkish-lowercase', () => assert.equal(groupKey(' IŞIK '), 'ışık'));

test('renaming into an existing group keeps the target group color', () => {
  const s = { projects: [{ id: 'a', dir: '/a', group: 'Work' }, { id: 'b', dir: '/b', group: 'Office' }], groupColors: { work: 'teal', office: 'red' } };
  assert.deepEqual(GC.moveGroupColor(s, 'Work', 'Office').groupColors, { office: 'red' });
  assert.deepEqual(P.renameGroup(s, 'Work', 'Office').groupColors, { office: 'red' });
  const t2 = { ...s, groupColors: { work: 'teal' } };   // the target has no color yet: it takes the source color
  assert.deepEqual(GC.moveGroupColor(t2, 'Work', 'Office').groupColors, { office: 'teal' });
});

test('free hex colors: valid #rrggbb is kept lowercased, presets stay, junk is dropped', async () => {
  const { normalizeGroupColor, groupCss } = await import('../src/project-groups.mjs');
  for (const f of [normalizeGroupColor, GC.normalizeGroupColor]) {
    assert.equal(f('blue'), 'blue');
    assert.equal(f('#A1B2C3'), '#a1b2c3');
    for (const bad of ['#abc', '#12345g', 'a1b2c3', '#a1b2c3ff', 'red; x', '', null, 7, undefined]) assert.equal(f(bad), '');
  }
  assert.equal(groupCss('teal'), 'var(--grp-teal)');
  assert.equal(groupCss('#00FF00'), '#00ff00');
  assert.equal(groupCss('nope'), '');
  const s1 = GC.setGroupColor({ projects: [] }, 'Work', '#AABBCC');
  assert.equal(GC.colorOf(s1, 'work'), '#aabbcc');
  assert.equal(GC.setGroupColor(s1, 'Work', '#zzz').groupColors, undefined);
  assert.deepEqual(GC.cleanGroupColors({ a: '#ABCDEF', b: 'pink', c: 'x', d: '#12' }), { a: '#abcdef', b: 'pink' });
});
