// The app-wide "New projects and chats start in Full access" setting: default off, new projects get skipPermissions
// when it is on, and the Studio start screen preselects Full access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { SETTINGS, OFFICE_ORDER } from '../src/settings-model.mjs';
import { startModeDefault, START_MODES, fullAccessDefaultChoice } from '../src/studio-ux.mjs';

const require = createRequire(import.meta.url);
const P = require('../src/projects.js');
const A = require('../src/accounts.js');
const mainSrc = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const base = () => ({ projects: [], accounts: [{ id: P.DEFAULT_ID ?? 'default' }], activeId: null });

test('the setting is a switch in the Projects section and in the Office popup, in en and tr', () => {
  const s = SETTINGS.find((x) => x.key === 'fullAccessDefault');
  assert.ok(s);
  assert.equal(s.type, 'switch');
  assert.equal(s.section, 'projects');
  assert.ok(OFFICE_ORDER.includes('fullAccessDefault'));
  for (const lang of ['en', 'tr']) {
    const loc = JSON.parse(readFileSync(new URL(`../locales/${lang}.json`, import.meta.url), 'utf8'));
    assert.ok(loc.sidebar.fullAccessDefault && loc.sidebar.fullAccessDefaultTitle && loc.settings.desc.fullAccessDefault, lang);
  }
  const en = JSON.parse(readFileSync(new URL('../locales/tr.json', import.meta.url), 'utf8'));
  assert.equal(en.sidebar.fullAccessDefault, 'Yeni proje ve sohbetler Tam yetki ile başlasın');
});

test('default is off: prefs report false and nothing is written until it is turned on', () => {
  assert.match(mainSrc, /fullAccessDefault: state\.fullAccessDefault === true/);
  assert.match(mainSrc, /\.\.\.\(raw\.fullAccessDefault === true \? \{ fullAccessDefault: true \} : \{\}\)/);
  assert.match(mainSrc, /const newProjectOpts = \(\) => \(state\.fullAccessDefault === true \? \{ skipPermissions: true \} : \{\}\)/);
});

test('addProject: a new project gets skipPermissions only when asked; an existing one is not changed', () => {
  const plain = P.addProject(base(), '/tmp/aaa').project;
  assert.equal(plain.skipPermissions, undefined);
  const full = P.addProject(base(), '/tmp/bbb', { skipPermissions: true });
  assert.equal(full.project.skipPermissions, true);
  assert.equal(P.skipPermissionsOf(full.project), true);
  const again = P.addProject(full.state, '/tmp/bbb', { skipPermissions: false });
  assert.equal(again.isNew, false);
  assert.equal(again.project.skipPermissions, true);
  const kept = P.addProject(plain ? P.addProject(base(), '/tmp/aaa').state : base(), '/tmp/aaa', { skipPermissions: true });
  assert.equal(kept.isNew, false);
  assert.equal(kept.project.skipPermissions, undefined);
});

test('addProject call sites: only user-created ones pass the setting; member workspaces and imports do not', () => {
  const calls = mainSrc.match(/P\.addProject\([^\n]*\)/g) || [];
  assert.ok(calls.length >= 6);
  const without = calls.filter((c) => !/newProjectOpts\(\)/.test(c));
  assert.equal(without.length, 3, without.join('\n'));   // ensurePersonal (member workspace), runImport and handoff adopt (handoff.js leaves skipPermissions out on purpose)
  assert.ok(without.some((c) => /P\.addProject\(state, dir\)/.test(c)), 'member workspace: no account, Default');
  assert.ok(without.some((c) => /accountId \? \{ accountId \}/.test(c)));
});

test('guiAsk does not blindly approve asks in a skip project', () => {
  assert.doesNotMatch(mainSrc, /if \(skip && !mailGuard/);
});

test('sessionEnv sets AGENT_OFFICE_FULL_ACCESS only for fullAccess true and deletes an inherited one', () => {
  assert.equal(A.sessionEnv({}, { fullAccess: true }).AGENT_OFFICE_FULL_ACCESS, '1');
  assert.equal('AGENT_OFFICE_FULL_ACCESS' in A.sessionEnv({}, { fullAccess: false }), false);
  assert.equal('AGENT_OFFICE_FULL_ACCESS' in A.sessionEnv({}), false);
  assert.equal('AGENT_OFFICE_FULL_ACCESS' in A.sessionEnv({ AGENT_OFFICE_FULL_ACCESS: '1' }, {}), false);
  assert.equal('AGENT_OFFICE_FULL_ACCESS' in A.sessionEnv({ AGENT_OFFICE_FULL_ACCESS: '1' }, { fullAccess: 'yes' }), false);
});

test('HQ and non-Claude projects never get the skip flag (so never the env var)', () => {
  const skip = { id: 'a', dir: '/tmp/a', skipPermissions: true };
  assert.equal(P.skipPermissionsArgs(skip).length, 1);
  assert.equal(P.skipPermissionsArgs({ ...skip, hq: true }).length, 0);
  assert.equal(P.skipPermissionsArgs({ ...skip, engine: 'opencode' }).length, 0);
  assert.equal(P.skipPermissionsArgs({ ...skip, engine: 'agy' }).length, 0);
});

test('turning the setting on needs the confirm; off never asks; a refusal saves nothing', async () => {
  let asked = 0;
  assert.equal(await fullAccessDefaultChoice(true, async () => { asked++; return true; }), true);
  assert.equal(asked, 1);
  assert.equal(await fullAccessDefaultChoice(true, async () => { asked++; return false; }), null);
  assert.equal(asked, 2);
  assert.equal(await fullAccessDefaultChoice(false, async () => { asked++; return true; }), false);
  assert.equal(asked, 2);
});

test('start screen: Full access is preselected when on, until a mode is picked', () => {
  const on = { fullAccessDefault: true, modes: START_MODES };
  assert.equal(startModeDefault({ ...on, current: '', touched: false }), 'bypassPermissions');
  assert.equal(startModeDefault({ ...on, current: '', touched: true }), '');
  assert.equal(startModeDefault({ ...on, current: 'plan', touched: false }), 'plan');
  assert.equal(startModeDefault({ fullAccessDefault: false, modes: START_MODES, current: '', touched: false }), '');
  assert.equal(startModeDefault({ fullAccessDefault: true, modes: ['', 'plan'], current: '', touched: false }), '');
  assert.equal(startModeDefault({ ...on, current: '', touched: false, noFullAccessDefault: true }), '');
  assert.equal(startModeDefault({ ...on, current: '', touched: false, noFullAccessDefault: false }), 'bypassPermissions');
});

test('an adopted (handed-in) project has no skipPermissions even when the default is on', () => {
  const opts = { accountId: 'default' };   // what the handoff adopt call site passes: no newProjectOpts()
  const r = P.addProject({ ...base(), fullAccessDefault: true }, '/tmp/handed', opts);
  assert.equal(r.project.skipPermissions, undefined);
  assert.equal(P.skipPermissionsOf(r.project), false);
});
