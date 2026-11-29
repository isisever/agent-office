// Contract v3.182: `tabs` in the project snapshot and how a receiver reads it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/link-core.js');
const HQ = require('../src/hq.js');

const tab = (i, status = 'idle', label = `#${i}`) => ({ sid: `s${i}`, label, status });
const office = { projects: [], workers: [], delivered: 0 };

test('snapshotOf lists at most 20 tabs, active first, with only sid, label and status', async () => {
  const list = [tab(1), tab(2, 'working'), tab(3, 'approval'), ...Array.from({ length: 30 }, (_, i) => tab(i + 4))];
  const tabList = list.map((t) => ({ ...t, path: '/Users/x/secret', prompt: 'do it' }));
  const s = C.snapshotOf([{ id: 'p1', name: 'shop', engine: 'claude', tabs: 33, tabList }], office);
  const tabs = s.projects[0].tabs;
  assert.equal(tabs.length, 20);
  assert.deepEqual(tabs.slice(0, 3).map((t) => t.sid), ['s3', 's2', 's1']);
  assert.deepEqual(Object.keys(tabs[0]).sort(), ['label', 'sid', 'status']);
  assert.equal(JSON.stringify(s).includes('secret'), false);
});

test('labels are cut to 60 characters and a project without tabs has no field', () => {
  const s = C.snapshotOf([{ id: 'p1', name: 'a', tabList: [tab(1, 'idle', 'x'.repeat(200))] }, { id: 'p2', name: 'b' }], office);
  assert.equal(s.projects[0].tabs[0].label.length <= 60, true);
  assert.equal('tabs' in s.projects[1], false);
});

test('cleanTabs drops malformed entries and bad statuses', () => {
  assert.deepEqual(C.cleanTabs(null), []);
  assert.deepEqual(C.cleanTabs([null, { sid: '../x y', status: 'idle' }, { sid: 'ok', status: 'bogus' }, tab(1)]), [tab(1)]);
});

test('a received snapshot without tabs (older peer) still parses; with tabs they are kept bounded', () => {
  const base = { id: 'p1', name: 'shop', status: 'idle', working: 0, sessions: 2, delivered: 0 };
  const old = C.cleanSnapshot({ projects: [base], workers: [] });
  assert.equal(old.projects[0].sessions, 2);
  assert.equal('tabs' in old.projects[0], false);
  const neu = C.cleanSnapshot({ projects: [{ ...base, tabs: Array.from({ length: 40 }, (_, i) => tab(i)) }], workers: [] });
  assert.equal(neu.projects[0].tabs.length, 20);
});

test('the peer cache and remoteRows keep tabs; a peer without them gives rows without the field', () => {
  const pub = 'pubA';
  const dev = (projects) => [{ pub, name: 'mini', online: true, projects }];
  const withTabs = HQ.remoteRows(HQ.mergePeerCache({}, dev([{ id: 'p1', name: 'site', tabs: [tab(1, 'working'), { sid: '', status: 'idle' }] }])), { [pub]: { online: true } });
  assert.deepEqual(withTabs[0].tabs, [tab(1, 'working')]);
  const without = HQ.remoteRows(HQ.mergePeerCache({}, dev([{ id: 'p1', name: 'site' }])), { [pub]: { online: true } });
  assert.equal('tabs' in without[0], false);
});
