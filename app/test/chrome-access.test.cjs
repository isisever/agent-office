// Claude in Chrome (--chrome): node --test app/test/chrome-access.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/projects.js');

const proj = (extra = {}) => ({ id: 'p1', dir: '/tmp/x', name: 'x', accountId: 'default', ...extra });
const stateOf = (project, extra = {}) => ({ projects: [project], ...extra });

test('inherit: follows the app-wide setting, on by default', () => {
  const p = proj();
  assert.deepEqual(P.chromeArgs(stateOf(p), p), ['--chrome']);
  assert.deepEqual(P.chromeArgs(stateOf(p, { chrome: true }), p), ['--chrome']);
  assert.deepEqual(P.chromeArgs(stateOf(p, { chrome: false }), p), []);
});

test('project override beats the app-wide setting, both ways', () => {
  const on = proj({ chrome: true });
  const off = proj({ chrome: false });
  assert.deepEqual(P.chromeArgs(stateOf(on, { chrome: false }), on), ['--chrome']);
  assert.deepEqual(P.chromeArgs(stateOf(off, { chrome: true }), off), []);
});

test('off passes nothing, never --no-chrome', () => {
  const p = proj({ chrome: false });
  assert.ok(!P.chromeArgs(stateOf(p), p).includes('--no-chrome'));
  assert.equal(P.chromeArgs(stateOf(p), p).length, 0);
});

test('every Claude session kind gets it: terminal, Studio chat, HQ, desk, manager', () => {
  for (const extra of [{}, { hq: true }, { staffOwner: 'm1' }, { manager: true }, { manager: false }]) {
    const p = proj(extra);
    assert.deepEqual(P.chromeArgs(stateOf(p), p), ['--chrome'], JSON.stringify(extra));
    const q = proj({ ...extra, chrome: false });
    assert.deepEqual(P.chromeArgs(stateOf(q), q), [], JSON.stringify(extra));
  }
});

test('only the Claude engine gets --chrome', () => {
  for (const engine of ['agy', 'commandcode', 'opencode']) {
    const p = proj({ engine });
    assert.deepEqual(P.chromeArgs(stateOf(p), p), [], engine);
  }
});

test('setProjectChrome: on, off, back to inherit; unchanged state is returned as is', () => {
  const s0 = stateOf(proj());
  assert.equal(P.setProjectChrome(s0, 'p1', null), s0);
  const s1 = P.setProjectChrome(s0, 'p1', false);
  assert.equal(s1.projects[0].chrome, false);
  assert.equal(P.setProjectChrome(s1, 'p1', false), s1);
  const s2 = P.setProjectChrome(s1, 'p1', true);
  assert.equal(s2.projects[0].chrome, true);
  const s3 = P.setProjectChrome(s2, 'p1', null);
  assert.ok(!('chrome' in s3.projects[0]));
  assert.equal(P.setProjectChrome(s0, 'nope', true), s0);
});

test('the claude launch line in main.js carries chromeArgs, and the i18n strings exist', () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /R\.claudeArgs\(\[[^\n]*P\.chromeArgs\(state, project\)/);
  for (const lang of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, `../locales/${lang}.json`), 'utf8'));
    for (const k of ['chrome', 'chromeTitle', 'projectChrome', 'projectChromeTitle', 'projectChromeDefault', 'projectChromeOn', 'projectChromeOff']) assert.ok(j.sidebar[k], `${lang} sidebar.${k}`);
  }
});
