'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pickResume, claimedFor, dedupeSessions } = require('../src/resume-pick.js');
const P = require('../src/projects.js');

const base = { resume: true, savedTranscript: true, hasHistory: true };

test('plain tab: resumes its saved id when the transcript is in its own folder', () => {
  assert.deepEqual(pickResume({ ...base, kind: 'plain', savedSid: 's1' }), { args: ['--resume', 's1'], clear: false });
});
test('plain tab: missing transcript or no id starts fresh, stale id cleared', () => {
  assert.deepEqual(pickResume({ ...base, kind: 'plain', savedSid: 's1', savedTranscript: false }), { args: [], clear: true });
  assert.deepEqual(pickResume({ ...base, kind: 'plain' }), { args: [], clear: false });
});
test('plain tab: the resume setting off means fresh', () => {
  assert.deepEqual(pickResume({ ...base, kind: 'plain', savedSid: 's1', resume: false }), { args: [], clear: true }, 'a stale id is forgotten');
  assert.deepEqual(pickResume({ ...base, kind: 'plain', resume: false }), { args: [], clear: false });
});
test('collision with the main tab or a live tab: fresh and the id is cleared', () => {
  assert.deepEqual(pickResume({ ...base, kind: 'plain', savedSid: 's1', claimed: ['s1'] }), { args: [], clear: true });
  assert.deepEqual(pickResume({ ...base, kind: 'main', savedSid: 's1', claimed: new Set(['s1']) }), { args: [], clear: true });
});
test('main tab: saved id wins over --continue; no usable id falls back to --continue', () => {
  assert.deepEqual(pickResume({ ...base, kind: 'main', savedSid: 's2' }).args, ['--resume', 's2']);
  assert.deepEqual(pickResume({ ...base, kind: 'main' }).args, ['--continue']);
  assert.deepEqual(pickResume({ ...base, kind: 'main', savedSid: 's2', savedTranscript: false }), { args: ['--continue'], clear: true });
  assert.deepEqual(pickResume({ ...base, kind: 'main', hasHistory: false }).args, []);
  assert.deepEqual(pickResume({ ...base, kind: 'main', resume: false }).args, []);
});
test('worktree tab and desk keep their old rules', () => {
  assert.deepEqual(pickResume({ ...base, kind: 'worktree', savedSid: 's3' }).args, ['--continue']);
  assert.deepEqual(pickResume({ ...base, kind: 'worktree', resume: false }).args, []);
  assert.deepEqual(pickResume({ ...base, kind: 'desk', savedSid: 's4', resume: false }).args, ['--resume', 's4']);
  assert.deepEqual(pickResume({ ...base, kind: 'desk', savedSid: 's4', savedTranscript: false }).args, []);
  assert.deepEqual(pickResume({ ...base, kind: 'desk', worktree: true }).args, ['--continue']);
});
test('setDeskSession: main tab id lives on the project; an empty id clears; duplicates are the caller\'s to clear', () => {
  const st = { projects: [{ id: 'p1', dir: '/w', tabs: [{ n: 2, sessionId: 'a' }] }] };
  const m = P.setDeskSession(st, 'p1', 1, 'a');
  assert.equal(m.projects[0].sessionId, 'a');
  const c = P.setDeskSession(m, 'p1', 2, '');
  assert.equal('sessionId' in P.tabsOf(c.projects[0])[0], false);
  assert.equal('sessionId' in P.setDeskSession(c, 'p1', 1, '').projects[0], false);
  assert.equal(P.normalizeTabs([{ n: 2, sessionId: 'a' }])[0].sessionId, 'a');
});

test('main tab --continue is checked against claimed: newest unclaimed, or fresh', () => {
  const nf = (...ids) => () => ids;
  assert.deepEqual(pickResume({ ...base, kind: 'main', newestFirst: nf('n1', 'n2') }).args, ['--resume', 'n1']);
  assert.deepEqual(pickResume({ ...base, kind: 'main', claimed: ['n1'], newestFirst: nf('n1', 'n2') }).args, ['--resume', 'n2']);
  assert.deepEqual(pickResume({ ...base, kind: 'main', claimed: ['n1', 'n2'], newestFirst: nf('n1', 'n2') }).args, []);
  assert.deepEqual(pickResume({ ...base, kind: 'main', newestFirst: nf() }).args, []);
  assert.deepEqual(pickResume({ ...base, kind: 'main', savedSid: 'gone', savedTranscript: false, claimed: ['n1'], newestFirst: nf('n1', 'n2') }), { args: ['--resume', 'n2'], clear: true });
});
test('claimedFor: live ids plus the saved ids of earlier tabs, never the tab itself or later ones', () => {
  const saved = { 1: 'm', 2: 'a', 3: 'b', 4: 'c' };
  const c = claimedFor({ live: ['x'], order: [1, 2, 3, 4], selfN: 3, savedOf: (n) => saved[n] });
  assert.deepEqual([...c].sort(), ['a', 'm', 'x']);
  assert.deepEqual([...claimedFor({ live: [], order: [1, 2], selfN: 1, savedOf: (n) => saved[n] })], []);
});
test('dedupeSessions: first holder keeps an id, running tab id wins over saved, empty stays empty', () => {
  assert.deepEqual(dedupeSessions([{ n: 1, saved: 'a' }, { n: 2, saved: 'a' }, { n: 3, live: 'b', saved: 'z' }, { n: 4 }, { n: 5, live: 'b' }]),
    [{ n: 1, sid: 'a' }, { n: 2, sid: '' }, { n: 3, sid: 'b' }, { n: 4, sid: '' }, { n: 5, sid: '' }]);
});
test('sessionsNewestFirst lists by mtime, newest first', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const TIO = require('../src/transfer-io.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-'));
  const dir = path.join(home, 'w'); fs.mkdirSync(dir);
  const h = require('../src/projects.js').historyDir(dir, path.join(home, '.claude'), home);
  fs.mkdirSync(h, { recursive: true });
  [['old', 1000], ['new', 3000], ['mid', 2000]].forEach(([n, t]) => { fs.writeFileSync(path.join(h, n + '.jsonl'), '{}'); fs.utimesSync(path.join(h, n + '.jsonl'), t, t); });
  assert.deepEqual(TIO.sessionsNewestFirst(dir, path.join(home, '.claude'), home), ['new', 'mid', 'old']);
  assert.equal(TIO.newestSession(dir, path.join(home, '.claude'), home), 'new');
});
test('main tab without a usable id never takes a sibling tab\'s saved transcript', () => {
  const saved = { 1: '', 2: 'X' };
  const claimed = claimedFor({ live: [], order: [1, 2], selfN: 1, savedOf: (n) => saved[n], main: true });
  assert.deepEqual([...claimed], ['X']);
  assert.deepEqual(pickResume({ ...base, kind: 'main', claimed, newestFirst: () => ['X', 'Y'] }).args, ['--resume', 'Y']);
  assert.deepEqual(pickResume({ ...base, kind: 'main', claimed, newestFirst: () => ['X'] }).args, []);
  const t2 = claimedFor({ live: [], order: [1, 2], selfN: 2, savedOf: (n) => saved[n] });
  assert.deepEqual(pickResume({ ...base, kind: 'plain', savedSid: 'X', claimed: t2 }).args, ['--resume', 'X']);
});

test('desk: an HQ-started desk begins a new conversation; the person\'s own start still resumes', () => {
  assert.deepEqual(pickResume({ ...base, kind: 'desk', savedSid: 's1', fresh: true }), { args: [], clear: false });
  assert.deepEqual(pickResume({ ...base, kind: 'desk', savedSid: 's1' }), { args: ['--resume', 's1'], clear: false });
  assert.deepEqual(pickResume({ ...base, kind: 'plain', savedSid: 's1', fresh: true }), { args: ['--resume', 's1'], clear: false });   // fresh only concerns desks
});

test('main: the fresh flag is consumed by every start and applies only with a prompt', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /const freshStart = freshDesks\.delete\(id\) && Boolean\(prompt\)/);
  assert.match(src, /fresh: kind === 'desk' && freshStart/);
});
