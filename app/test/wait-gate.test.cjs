'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { skipsPrompts, tabsAllSkip, gateOffice, gateLive, guiGuard } = require('../src/wait-gate.js');

const w = { tool: 'Bash', since: 1 };

test('skipsPrompts: only a tab started with skip; the switch alone does not count', () => {
  assert.equal(skipsPrompts({ startedSkip: true }), true);
  assert.equal(skipsPrompts({ skip: true }), false);   // switch on, tab started without skip: it still asks
  assert.equal(skipsPrompts({}), false);
  assert.equal(skipsPrompts(), false);
});

test('tabsAllSkip: every running tab started with skip, and at least one', () => {
  assert.equal(tabsAllSkip([true, true]), true);
  assert.equal(tabsAllSkip([true, false]), false);   // a busy tab started without skip keeps its approval
  assert.equal(tabsAllSkip([]), false);
  assert.equal(tabsAllSkip(undefined), false);
  // switch on, tab not started with skip: the approval stays visible
  const name = 'p';
  const skipNames = tabsAllSkip([skipsPrompts({ skip: true, startedSkip: false })]) ? [name] : [];
  assert.deepEqual(gateOffice([{ name, waiting: w }], skipNames)[0].waiting, w);
});

test('gateOffice clears waiting only for skip projects', () => {
  const out = gateOffice([{ name: 'webko', waiting: w }, { name: 'b', waiting: w }, { name: 'c', waiting: null }], new Set(['webko']));
  assert.equal(out[0].waiting, null);
  assert.deepEqual(out[1].waiting, w);   // a real request still waits (auto-approve only, or asking mode)
  assert.equal(out[2].waiting, null);
});

test('gateOffice keeps the list when nothing skips, and takes arrays', () => {
  const list = [{ name: 'a', waiting: w }];
  assert.equal(gateOffice(list, new Set()), list);
  assert.equal(gateOffice(list, ['a'])[0].waiting, null);
  assert.equal(gateOffice(null, ['a']), null);
});

test('gateLive: approval becomes working under skip only', () => {
  assert.equal(gateLive('approval', true), 'working');
  assert.equal(gateLive('approval', false), 'approval');
  assert.equal(gateLive('working', true), 'working');
  assert.equal(gateLive(undefined, true), undefined);
});

test('a resolved request disappears: no waiting left means no badge', () => {
  assert.equal(gateOffice([{ name: 'a', waiting: null }], ['x'])[0].waiting, null);
});

test('gateOffice keeps a wait recorded with guard path under skip', () => {
  const list = [{ name: 'a', waiting: { ...w, guard: 'path' } }, { name: 'b', waiting: w }];
  const out = gateOffice(list, ['a', 'b']);
  assert.deepEqual(out[0].waiting, { ...w, guard: 'path' });
  assert.equal(out[1].waiting, null);
  // a wait whose open list carries a path guard stays too
  assert.ok(gateOffice([{ name: 'a', waiting: { ...w, open: [{ ...w, guard: 'path' }] } }], ['a'])[0].waiting);
});

test('gateLive keeps approval for a path guard under skip', () => {
  assert.equal(gateLive('approval', true, 'path'), 'approval');
  assert.equal(gateLive('approval', true, { guard: 'path' }), 'approval');
  assert.equal(gateLive('approval', true, undefined), 'working');
  assert.equal(gateLive('approval', true, 'other'), 'working');
});

test('plugin-shaped path-guard wait goes through the gate the way main.js does', () => {
  // a Skip tab hits a protected-path dialog: the hook records waiting with guard 'path' (plugin/hooks/register.tsx)
  const waiting = { tool: 'Edit', since: 5, detail: '.git/config', guard: 'path', open: [{ tool: 'Edit', since: 5, guard: 'path' }] };
  const flags = [true];                                   // projectSkips(): the only tab started with skip
  assert.equal(tabsAllSkip(flags), true);
  const projects = gateOffice([{ name: 'p', waiting }], new Set(tabsAllSkip(flags) ? ['p'] : []));
  assert.equal(projects[0].waiting.guard, 'path');       // Mac badge, notification and phone still see the dialog
  const guard = projects[0].waiting;                      // liveGuardOf(): the session's waiting
  assert.equal(gateLive('approval', skipsPrompts({ startedSkip: true }), guard), 'approval');
  // a plain wait under skip is still dropped
  assert.equal(gateOffice([{ name: 'p', waiting: { tool: 'Bash', since: 1 } }], ['p'])[0].waiting, null);
});

test('guiGuard: any open GUI ask is a real question, so a Skip-permissions GUI tab keeps its approval', () => {
  const asks = [{ id: 'r1', tool: 'Bash' }];   // built by gui-proc from can_use_tool: no guard field
  assert.equal(gateLive('approval', true, guiGuard(asks)), 'approval');
  assert.equal(guiGuard([]), undefined);
  assert.equal(guiGuard(undefined), undefined);
  assert.equal(gateLive('working', true, guiGuard([])), 'working');
});
