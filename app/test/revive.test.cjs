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

test('the prompt is one safe command-line argument', () => {
  const R = require('../src/resume.js');
  assert.equal(R.promptArg(V.REVIVE_PROMPT), V.REVIVE_PROMPT);
});
