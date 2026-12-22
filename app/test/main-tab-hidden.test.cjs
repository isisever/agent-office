'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/projects');
const CTLO = require('../src/ctl-ops');

const base = (tabs) => ({ projects: [{ id: 'a', name: 'A', dir: '/x', sessionId: 's', ...(tabs ? { tabs } : {}) }] });
const project = (s) => P.findProject(s, 'a');

function close(state) {
  let s = state;
  CTLO.closeMainTab({ P, getState: () => s, setState: (n) => { s = n; }, commit: () => {}, rememberClosed: () => {}, killPty: () => {},
    lastSid: new Map(), forgetRevive: () => {}, perProjectMaps: [], attachedFiles: { forget: () => {} }, asleep: new Map() }, project(s));
  return s;
}

test('closing tab 1 beside another tab takes it out of the strip', () => {
  const s = close(base([{ n: 2, dir: '/x' }]));
  assert.equal(P.mainTabHidden(project(s)), true);
  assert.ok(!project(s).sessionId);
});

test('tab 1 as the only tab is never hidden', () => {
  const s = close(base());
  assert.equal(project(s).mainClosed, undefined);
  assert.equal(P.mainTabHidden({ mainClosed: true }), false);
});

test('a closed tab 1 survives a reload and can be opened again', () => {
  const s = close(base([{ n: 2, dir: '/x' }]));
  assert.equal(project(P.normalizeState(JSON.parse(JSON.stringify(s)))).mainClosed, true);
  assert.equal(project(P.setMainClosed(s, 'a', false)).mainClosed, undefined);
});

test('main clears the flag on a start of tab 1 and when the last other tab closes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /!r\.tab && r\.project\.mainClosed\) commit\(P\.setMainClosed\(state, r\.project\.id, false\)\)/);
  assert.match(src, /id === p\.id && P\.mainTabHidden\(p\)\) \{ asleep\.set\(id, \{\}\); continue; \}/);
  assert.match(src, /P\.setMainClosed\(next, project\.id, false\)/);
});
