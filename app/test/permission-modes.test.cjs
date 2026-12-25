'use strict';
// Full access (bypassPermissions) flow: chat:setting's guard order in main.js, the start screen's path, the picker's confirm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const STU = require('../src/studio.js');
const ML = require('../src/model-list.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const MAIN = read('main.js');
const handler = MAIN.slice(MAIN.indexOf("ipcMain.handle('chat:setting'"), MAIN.indexOf('/** v3.120 turns a project\'s Auto-approve on'));

test('entersBypass only for an unlocked chat picking bypassPermissions; a lock keeps the mode', () => {
  assert.equal(STU.entersBypass('', 'mode', 'bypassPermissions'), true);
  assert.equal(STU.entersBypass('', 'mode', 'plan'), false);
  assert.equal(STU.entersBypass('', 'model', 'bypassPermissions'), false);
  assert.equal(STU.entersBypass('bypass', 'mode', 'bypassPermissions'), false);
  assert.equal(STU.entersBypass('desk', 'mode', 'bypassPermissions'), false);
  assert.equal(STU.settingAllowed('bypass', 'mode'), false);
  assert.equal(STU.settingAllowed('desk', 'mode'), false);
});

test('chat:setting: the Full access branch runs before the general path, which never reaches bypassPermissions', () => {
  const enters = handler.indexOf('STU.entersBypass(');
  const allowed = handler.indexOf('STU.settingAllowed(');
  const general = handler.indexOf('t.setting(');
  assert.ok(enters > 0 && allowed > enters && general > allowed, 'entersBypass, then settingAllowed, then the general setting');
  const branch = handler.slice(enters, allowed);
  assert.match(branch, /project\.hq \|\| P\.engineOf\(project\) !== 'claude'\) return 'locked'/, 'hq and non-Claude projects are locked');
  assert.match(branch, /t\.live\(\)\.busy \|\| t\.asks\(\)\.length \|\| voiceTurns\.pending\(String\(id\)\) \|\| !idleSession\(String\(id\)\)\) return 'busy'/, 'mid-turn or open asks are busy');
  assert.match(branch, /delete kept\.mode/, 'a kept mode pick is dropped');
  assert.match(branch, /setSkipPermissionsOf\(project\.id, true\)/, 'Skip permissions is turned on');
  assert.ok(branch.indexOf("return 'busy'") < branch.indexOf('setSkipPermissionsOf'), 'busy is answered before anything changes');
  assert.match(branch, /restarted\.includes\(String\(id\)\)[\s\S]*startPty\(String\(id\), \{ sessionId: sid, resume: true \}\)/,
    'when Skip permissions was already on and nothing restarted, this chat is restarted itself');
  // the general path would send set_permission_mode bypassPermissions, which claude refuses mid-session
  assert.ok(ML.allowedMode(['bypassPermissions', 'plan'], 'bypassPermissions'), 'the list allows it, so only the branch order keeps it out');
});

test('start screen: Full access turns Skip permissions on before the tab is added and sends no setting', () => {
  const app = read('renderer', 'app.js');
  const fn = app.slice(app.indexOf('async function startStudioSession'), app.indexOf('async function closeTab'));
  const skip = fn.indexOf('setSkipPermissions?.(projectId, true)');
  assert.ok(skip > 0 && skip < fn.indexOf('await addTab('), 'Skip permissions is set before addTab');
  assert.match(fn, /plan\.fullAccess/);
});

test('mode picker: Full access awaits the confirm before the mode is set', () => {
  const src = read('renderer', 'mode-picker.js');
  const pick = src.slice(src.indexOf('async function pick('), src.indexOf('function open()'));
  const confirm = pick.indexOf('await (opts.confirm || confirmFullAccess)()');
  assert.ok(confirm > 0, 'awaits the confirm');
  assert.ok(confirm < pick.indexOf('select.value = m'), 'before select.value is set');
  assert.ok(confirm < pick.indexOf("dispatchEvent(new Event('change'"), 'before the change event');
  assert.match(pick, /confirm[^\n]*\)\) return;/, 'a declined confirm returns');
  assert.match(src, /i\?\.addEventListener\('blur', \(\) => i\.setAttribute\('tabindex', '-1'\)\)/, 'the (i) button leaves the Tab order on blur');
});
