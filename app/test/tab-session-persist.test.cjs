'use strict';
// Chats going empty after an update: an extra Claude tab must keep its conversation id in state.json so the next launch
// resumes it (--resume) instead of starting an empty session; saves are atomic and a killed process loses nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../src/projects.js');
const SF = require('../src/state-file.js');

test('a plain extra tab keeps its sessionId through normalize; a shell tab never does', () => {
  const tabs = P.normalizeTabs([{ n: 2, sessionId: 'abc-1' }, { n: 3, sessionId: 'bad id' }, { n: 4, dir: '/w', shell: true, sessionId: 'abc-2' }]);
  assert.deepEqual(tabs, [{ n: 2, sessionId: 'abc-1' }, { n: 3 }, { n: 4, dir: '/w', shell: true }]);
});

test('setDeskSession records a plain tab, ignores shells and unknown tabs, and is idempotent', () => {
  const state = { projects: [{ id: 'p1', dir: '/w', tabs: [{ n: 2 }, { n: 3, dir: '/w', shell: true }] }] };
  const next = P.setDeskSession(state, 'p1', 2, 'sess-1');
  assert.equal(P.tabsOf(next.projects[0])[0].sessionId, 'sess-1');
  assert.equal(P.setDeskSession(next, 'p1', 2, 'sess-1'), next);
  assert.equal(P.setDeskSession(state, 'p1', 3, 'sess-1'), state);
  assert.equal(P.setDeskSession(state, 'p1', 9, 'sess-1'), state);
});

test('save then kill: the session id survives a reload from disk, no temp file left', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabsid-'));
  const file = path.join(dir, 'state.json');
  const state = P.setDeskSession({ projects: [{ id: 'p1', dir: '/w', tabs: [{ n: 2 }] }] }, 'p1', 2, 'sess-7');
  SF.writeAtomic(file, JSON.stringify({ projects: state.projects }));
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(P.normalizeTabs(back.projects[0].tabs)[0].sessionId, 'sess-7');
  fs.rmSync(dir, { recursive: true });
});

test('main.js persists tab sessions on quit and resumes a plain tab by its sessionId', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /function killAll\(\) \{\n {2}if \(!quitting && state\) \{ checkTurns\(\); try \{ persistTabSessions\(\)/);
  assert.match(src, /tab\.sessionId && \(tab\.staffId \|\| resume\)/);
});
