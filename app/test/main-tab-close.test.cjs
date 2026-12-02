'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/projects');

const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const handler = src.slice(src.indexOf("ipcMain.handle('tabs:close'"));
const mainBranch = handler.slice(0, handler.indexOf('const tab = P.tabsOf'));

test('closing the main tab clears the saved session id', () => {
  let s = { projects: [{ id: 'a', name: 'A', dir: '/x', sessionId: 'old-session' }] };
  s = P.setDeskSession(s, 'a', P.MAIN_TAB, '');
  assert.ok(!P.findProject(s, 'a').sessionId);
  assert.match(mainBranch, /P\.setDeskSession\(state, p\.id, P\.MAIN_TAB, ''\)[\s\S]*commit\(state\)/);
});

test('closing the main tab is refused while a dispatched task is open', () => {
  const i = mainBranch.indexOf('guiTaskOpen(p.id)');
  assert.ok(i > 0 && i < mainBranch.indexOf('showMessageBox(win, {\n      type: \'question\''));
  assert.match(mainBranch, /busy: true/);
});

test('closing the main tab drops the same per-tab state as dropTab', () => {
  for (const frag of ['forgetRevive(p.id)', 'deskTail, pendingFails, guiPicks', 'attachedFiles.forget(p.id)']) assert.ok(mainBranch.includes(frag), frag);
});
