// Studio handoff: the pure menu/banner model and the wiring into the Studio project menu, session menu and sidebar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handoffMenuModel, ownerOf, handoffBanner, bannerVisible, percent } from '../src/studio-handoff.mjs';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const link = { devices: [{ id: 'a', name: 'Mac', online: true }, { id: 'b', name: 'PC', online: false }], owners: [] };

test('menu model lists paired devices, offline ones flagged, Claude-only', () => {
  const m = handoffMenuModel({ dir: '/x', engine: 'claude' }, link);
  assert.equal(m.kind, 'devices');
  assert.equal(m.claude, true);
  assert.deepEqual(m.devices.map((d) => d.online), [true, false]);
  assert.equal(handoffMenuModel({ dir: '/x', engine: 'agy' }, link).claude, false);
});

test('no paired device means no entry', () => {
  assert.equal(handoffMenuModel({ dir: '/x', engine: 'claude' }, { devices: [] }), null);
  assert.equal(handoffMenuModel(null, link), null);
});

test('an unknown-outcome handoff replaces the device list with ask again / keep here', () => {
  const l = { ...link, owners: [{ dir: '/x', deviceName: 'PC', unknown: true, online: true }] };
  assert.deepEqual(handoffMenuModel({ dir: '/x', engine: 'claude' }, l), { kind: 'unknown', device: 'PC', dir: '/x', online: true });
});

test('ownerOf matches by folder', () => {
  const l = { owners: [{ dir: '/x', deviceName: 'PC', unknown: false, online: false }] };
  assert.equal(ownerOf({ dir: '/x' }, l).deviceName, 'PC');
  assert.equal(ownerOf({ dir: '/y' }, l), null);
  assert.equal(ownerOf({}, l), null);
});

test('banner splits offers and transfers; percent is clamped', () => {
  const b = handoffBanner({ handoffs: { in: [{ id: '1' }, {}], out: [{ id: '2' }] } });
  assert.equal(b.incoming.length, 1);
  assert.equal(b.outgoing.length, 1);
  assert.equal(bannerVisible(b), true);
  assert.equal(bannerVisible(handoffBanner(null)), false);
  assert.equal(percent(5, 0), 0);
  assert.equal(percent(300, 200), 100);
});

test('Studio wires handoff, folder and session entries to the Office IPC', () => {
  const s = rd('../renderer/studio.js');
  const menu = s.slice(s.indexOf('function projectMenu'), s.indexOf('async function changeFolder'));
  assert.match(menu, /handoffMenuModel/);
  assert.match(menu, /api\.link\.handOff/);
  assert.match(menu, /api\.link\?\.handoffAsk/);
  assert.match(menu, /api\.projects\?\.openFolder/);
  assert.match(menu, /api\.projects\?\.exportSession/);
  assert.match(menu, /api\.projects\?\.importSession/);
  const sess = s.slice(s.indexOf('function sessionMenu'), s.indexOf('function toggleSessionPin'));
  assert.match(sess, /exportSession/);
  assert.match(s, /api\.link\?\.handoffAnswer/);
  assert.match(s, /api\.link\?\.onChange/);
  assert.match(rd('../preload.js'), /exportSession: \(id, sid\) => ipcRenderer\.invoke\('projects:exportSession', id, sid\)/);
  assert.match(rd('../main.js'), /ipcMain\.handle\('projects:exportSession'/);
});

import { rowEngine, engineLabelKey, costChipVisible, chatLock } from '../src/studio-row.mjs';

test('studio row helpers: engine label, cost chip visibility, chat lock', () => {
  assert.equal(rowEngine({ engine: 'opencode' }), 'opencode');
  assert.equal(rowEngine({}), 'claude');
  assert.equal(engineLabelKey({ engine: 'agy' }), 'sidebar.agyHint');
  assert.equal(engineLabelKey({}), 'sidebar.engineClaude');
  assert.equal(costChipVisible({ id: 'p', engine: 'claude' }, new Map()), false);
  assert.equal(costChipVisible({ id: 'p', engine: 'claude' }, new Map([['p', {}]])), true);
  assert.equal(chatLock({ dir: '/x' }, { owners: [] }), null);
  assert.deepEqual(chatLock({ dir: '/x' }, { owners: [{ dir: '/x', deviceName: 'Mac', unknown: true }] }), { device: 'Mac', unknown: true });
});

test('Review fixes: clicked session id, real chat lock, debounced refresh, answer rollback', () => {
  const s = rd('../renderer/studio.js');
  assert.match(s, /exportSession\?\.\(projectId, sid\)/);
  const main = rd('../main.js');
  assert.match(main, /ipcMain\.handle\('projects:exportSession', \(_e, id, sid\)/);
  assert.match(main, /function pickedSession\(p, configDir, home, sid\)[\s\S]*?sessionsNewestFirst\(p\.dir, configDir, home\)\.includes\(id\)/);
  assert.match(main, /if \(!sessionId\) return await dialog\.showMessageBox\(win, \{ type: 'info', message: T\('main\.moveNoSession'\)/);
  assert.match(main, /handingOff: handoffLocks\.has\(p\.id\)/);
  assert.match(s, /\.chat-input, #terminal \.chat-send, #terminal \.chat-attach'\)\) \/\*\* @type \{HTMLButtonElement\} \*\/ \(n\)\.disabled = Boolean\(lock\)/);
  assert.match(rd('../renderer/chat.js'), /async function submit\(\) \{\n {4}if \(document\.body\.classList\.contains\('st-chat-locked'\)\) return;/);
  assert.match(s, /setTimeout\(\(\) => \{ void refresh\(\); \}, 250\)/);
  assert.match(s, /if \(seq !== refreshSeq\) return;/);
  assert.match(s, /answered\.delete\(id\); toast\(t\('studio\.handoffFailed'\)\)/);
});
