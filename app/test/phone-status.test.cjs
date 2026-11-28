'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../src/link-core');

const office = { projects: [{ name: 'video', working: 0, isBossBusy: false }], workers: [], delivered: 0 };

test('a project whose GUI chat runs a turn is working before the transcript shows it', () => {
  const idle = C.snapshotOf([{ id: 'a1', name: 'video', engine: 'claude' }], office);
  assert.strictEqual(idle.projects[0].status, 'idle');   // the stale status the phone showed
  const woken = C.snapshotOf([{ id: 'a1', name: 'video', engine: 'claude', live: 'working' }], office);
  assert.strictEqual(woken.projects[0].status, 'working');
  const ask = C.snapshotOf([{ id: 'a1', name: 'video', engine: 'claude', live: 'approval' }], office);
  assert.strictEqual(ask.projects[0].status, 'approval');
});

test('wiring: main.js publishes the live tab state, the phone applies the ctl-proj status and polls', () => {
  const root = path.join(__dirname, '..', '..');
  const main = fs.readFileSync(path.join(root, 'app', 'main.js'), 'utf8');
  assert.match(main, /\.\.\.liveTabsOf\(p\.id\)/);
  const model = fs.readFileSync(path.join(root, 'ios', 'AgentOfficeRemote', 'WorkletModel.swift'), 'utf8');
  assert.match(model, /proj\["status"\] as\? String/);
  assert.match(model, /func projectVisible/);
  const sess = fs.readFileSync(path.join(root, 'ios', 'AgentOfficeRemote', 'Sessions.swift'), 'utf8');
  assert.strictEqual((sess.match(/link\.projectVisible\(projectId, true\)/g) || []).length, 2);
});

test('the Office list carries real session and working counts (not only live subagent workers)', () => {
  const o = { projects: [{ name: 'video', sessions: 2, working: 0, isBossBusy: true }, { name: 'quiet', sessions: 0, working: 0 }], workers: [], delivered: 0 };
  const snap = C.snapshotOf([{ id: 'a1', name: 'video' }, { id: 'b2', name: 'quiet', tabs: 1 }, { id: 'c3', name: 'tabbed', tabs: 1, live: 'working' }], o);
  assert.deepStrictEqual(snap.projects.map((p) => [p.status, p.sessions, p.working]), [['working', 2, 1], ['idle', 1, 0], ['working', 1, 1]]);
});

test('readOffice counts live sessions per project', () => {
  const S = require('../src/sessions');
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-off-'));
  fs.mkdirSync(path.join(root, 'sessions'));
  const now = Date.now();
  fs.writeFileSync(path.join(root, 'sessions', 's1.json'), JSON.stringify({ project: 'video', updatedAt: now, workers: [], stats: { isBossBusy: true } }));
  fs.writeFileSync(path.join(root, 'sessions', 's2.json'), JSON.stringify({ project: 'video', updatedAt: now, workers: [] }));
  const d = S.readOffice(['video'], now, root);
  assert.strictEqual(d.projects[0].sessions, 2);
});
