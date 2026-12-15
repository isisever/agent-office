'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../src/revive.js');

const now = 1_000_000;

test('an idle tab that exits is not revived', () => {
  assert.deepEqual(V.reviveDecision({ hadMark: false, exitCode: 1, now }), { revive: false, prompt: false, reason: 'idle' });
});

test('a tab that died mid-turn is revived once with the carry-on prompt', () => {
  assert.deepEqual(V.reviveDecision({ hadMark: true, exitCode: 137, now }), { revive: true, prompt: true, reason: 'died-mid-turn' });
  assert.deepEqual(V.reviveDecision({ hadMark: true, exitCode: null, now }).revive, true);
});

test('a deliberate exit (code 0) is never revived', () => {
  assert.equal(V.reviveDecision({ hadMark: true, exitCode: 0, now }).reason, 'deliberate-exit');
});

test('the settings switch it off', () => {
  assert.equal(V.reviveDecision({ hadMark: true, exitCode: 1, resumeWork: false, now }).revive, false);
  assert.equal(V.reviveDecision({ hadMark: true, exitCode: 1, resume: false, now }).revive, false);
});

test('while the person is typing the tab restarts but gets no prompt', () => {
  assert.deepEqual(V.reviveDecision({ hadMark: true, exitCode: 1, typing: true, now }), { revive: true, prompt: false, reason: 'died-mid-turn' });
});

test('loop guard: at most two automatic revives per window', () => {
  let recent = [];
  for (let i = 0; i < 2; i++) {
    assert.equal(V.reviveDecision({ hadMark: true, exitCode: 1, recent, now: now + i }).revive, true);
    recent = V.noteRevive(recent, now + i);
  }
  assert.equal(V.reviveDecision({ hadMark: true, exitCode: 1, recent, now: now + 5 }).reason, 'loop-guard');
  // old revives fall out of the window
  assert.equal(V.reviveDecision({ hadMark: true, exitCode: 1, recent, now: now + V.REVIVE_WINDOW_MS + 10 }).revive, true);
  assert.equal(V.noteRevive(recent, now + V.REVIVE_WINDOW_MS + 10).length, 1);
});

test('isTyping: a draft or recent input', () => {
  assert.equal(V.isTyping({ draft: true, now }), true);
  assert.equal(V.isTyping({ inputAt: now - 2000, now }), true);
  assert.equal(V.isTyping({ inputAt: now - V.TYPING_QUIET_MS - 1, now }), false);
  assert.equal(V.isTyping({ inputAt: 0, now }), false);
});

test('deadBusyTabs: marked tabs whose process is gone', () => {
  const marks = { a: 's1', b: '', c: 's3' };
  const tabs = [{ id: 'a', alive: false }, { id: 'b', alive: true }, { id: 'c', alive: false }, { id: 'd', alive: false }];
  assert.deepEqual(V.deadBusyTabs(marks, tabs), ['a', 'c']);
});

test('restartPrompt: only after a death mid-turn and when not typing', () => {
  assert.equal(V.restartPrompt({ diedBusy: true }), V.REVIVE_PROMPT);
  assert.equal(V.restartPrompt({ diedBusy: false }), '');
  assert.equal(V.restartPrompt({ diedBusy: true, typing: true }), '');
});

test('the restart prompts keep the work to this session and never pick up unrelated changes', () => {
  const R = require('../src/resume.js');
  const limit = R.limitCarryOnPrompt ? R.limitCarryOnPrompt({}) : '';
  for (const p of [V.REVIVE_PROMPT, R.RESUME_PROMPT, R.UNFINISHED_PROMPT, limit].filter(Boolean)) {
    assert.match(p, /own (task list|unfinished)|this session/);
    assert.match(p, /Do not pick up unrelated changes seen in git status or files/);
    assert.doesNotMatch(p, /continue the unfinished work from/);
  }
});

test('the prompt is one safe command-line argument', () => {
  const R = require('../src/resume.js');
  assert.equal(R.promptArg(V.REVIVE_PROMPT), V.REVIVE_PROMPT);
});

test('died: a signal kill arrives as exitCode 0 plus a signal; SIGINT stays deliberate', () => {
  assert.equal(V.died({ exitCode: 0, signal: 9 }), true);
  assert.equal(V.died({ exitCode: 0, signal: 15 }), true);
  assert.equal(V.died({ exitCode: 0, signal: 0 }), false);
  assert.equal(V.died({ exitCode: 0 }), false);
  assert.equal(V.died({ exitCode: 1, signal: 0 }), true);
  assert.equal(V.died({ exitCode: 0, signal: 2 }), false);
});

test('a signal-killed tab (exitCode 0, SIGKILL) is revived; SIGINT is not', () => {
  assert.equal(V.reviveDecision({ hadMark: true, exitCode: 0, signal: 9, now }).revive, true);
  assert.equal(V.reviveDecision({ hadMark: true, exitCode: 0, signal: 2, now }).reason, 'deliberate-exit');
});

test('restartPrompt respects the settings', () => {
  assert.equal(V.restartPrompt({ diedBusy: true, resumeWork: false }), '');
  assert.equal(V.restartPrompt({ diedBusy: true, resume: false }), '');
  assert.equal(V.restartPrompt({ diedBusy: true, resume: true, resumeWork: true }), V.REVIVE_PROMPT);
});

test('keepsDiedNote: only revivable deaths keep the manual-restart note', () => {
  assert.equal(V.keepsDiedNote('died-mid-turn'), true);
  assert.equal(V.keepsDiedNote('loop-guard'), true);
  for (const r of ['idle', 'setting-off', 'deliberate-exit', 'login', 'unavailable', 'not-claude', '']) assert.equal(V.keepsDiedNote(r), false);
});

test('keepsDiedNote agrees with reviveDecision reasons', () => {
  assert.equal(V.keepsDiedNote(V.reviveDecision({ hadMark: true, exitCode: 0, now }).reason), false);
  assert.equal(V.keepsDiedNote(V.reviveDecision({ hadMark: true, exitCode: 1, resumeWork: false, now }).reason), false);
  assert.equal(V.keepsDiedNote(V.reviveDecision({ hadMark: true, exitCode: 1, recent: [now - 1, now - 2], now }).reason), true);
});
