'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pickResume } = require('../src/resume-pick.js');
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
  assert.deepEqual(pickResume({ ...base, kind: 'plain', savedSid: 's1', resume: false }), { args: [], clear: false });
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
