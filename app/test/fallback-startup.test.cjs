'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const FB = require('../src/fallback.js');

const NOW = 1_000_000;
const accounts = [{ id: 'think', name: 'ThinkOne', auth: { state: 'in' } }, { id: 'default', name: 'Default', auth: { state: 'in' } }];
const base = { choice: 'default', model: 'opus', own: 'opus', second: null, current: 'think', home: 'think', accounts, marks: {}, modelMarks: {}, now: NOW };

test('an account with an unexpired mark moves to the fallback before resuming', () => {
  const plan = FB.limitedStartMove({ ...base, mark: { at: NOW - 10, until: NOW + 5000 }, marks: { think: { at: NOW - 10, until: NOW + 5000 } } });
  assert.ok(plan);
  assert.equal(plan.id, 'default');
});

test('an expired mark keeps the project where it is', () => {
  const mark = { at: NOW - 9000, until: NOW - 1 };
  assert.equal(FB.limitedStartMove({ ...base, mark, marks: { think: mark } }), null);
});

test('no mark and no usage limit keeps the project where it is', () => {
  assert.equal(FB.limitedStartMove({ ...base }), null);
});

test('a limited account with nowhere to go starts where it is', () => {
  const mark = { at: NOW - 10, until: NOW + 5000 };
  assert.equal(FB.limitedStartMove({ ...base, mark, marks: { think: mark }, accounts: [accounts[0]] }), null);
});

test('a GUI stream limit error is a hit without a transcript', () => {
  const hit = FB.guiLimitHit("You've hit your 5-hour limit · resets 3:40pm", NOW);
  assert.ok(hit);
  assert.equal(hit.at, NOW);
  assert.equal(FB.guiLimitHit('API Error: 500', NOW), null);
});

test('an idle chat on a marked account gets a hit once per mark; a free account none', () => {
  const mark = { at: NOW - 10, until: NOW + 5000 };
  assert.equal(FB.idleLimitHit({ mark, now: NOW }).at, NOW - 10);
  assert.equal(FB.idleLimitHit({ now: NOW }), null);
});

test('an idle chat move waits while any tab of the project is mid-turn', () => {
  assert.equal(FB.idleMoveReady([false, false]), true);
  assert.equal(FB.idleMoveReady([false, true]), false);
  assert.equal(FB.idleMoveReady([]), true);
});

test('a no-backup plan is not redone for the same limit window', () => {
  const entry = FB.retryEntry({ wait: NOW + 500000, hitAt: 100, now: NOW });
  assert.equal(entry.until, NOW + 60000);   // capped so a freed account is noticed
  assert.equal(FB.retryGate(entry, { hitAt: 100, now: NOW + 1500 }), false);
  assert.equal(FB.retryGate(entry, { hitAt: 101, now: NOW + 1500 }), true);   // a newer hit
  assert.equal(FB.retryGate(entry, { hitAt: 100, now: NOW + 60000 }), true);   // the window ended
  assert.equal(FB.retryGate(undefined, { hitAt: 1, now: NOW }), true);
});

test('no count or time limit on moves; only a limited target is refused', () => {
  const recent = Array.from({ length: 10 }, (_, i) => NOW - 1000 * (i + 1));
  assert.equal(FB.switchAllowed(recent, NOW).ok, true);
  const acc = (id, pct, resetsAt) => ({ id, auth: { state: 'in' }, usage: { updatedAt: NOW - 1000, fiveHour: { pct, resetsAt } } });
  const marks = {};
  // current is limited, b has quota: switch, however many recent moves
  assert.equal(FB.pickBackup({ choice: 'auto', current: 'a', accounts: [acc('a', 100, NOW + 3600e3), acc('b', 10, NOW + 3600e3)], marks, now: NOW }).id, 'b');
  // the only other account is limited: no switch
  assert.equal(FB.pickBackup({ choice: 'auto', current: 'a', accounts: [acc('a', 100, NOW + 7200e3), acc('b', 100, NOW + 3600e3)], marks, now: NOW }).reason, 'allLimited');
});

test('an idle hit is marked so the retry gate can ignore its moving timestamp', () => {
  const mark = { at: NOW - 10, until: NOW + 5000 };
  assert.equal(FB.idleLimitHit({ mark, now: NOW }).idle, true);
});

test('no ping-pong: an account left on a limit stays out until its marked reset, even if a newer quota file says 50%', () => {
  const acc = (id, pct) => ({ id, auth: { state: 'in' }, usage: { updatedAt: NOW, fiveHour: { pct, resetsAt: NOW + 3600e3 } } });
  const markA = { ...FB.limitMark({ resets: [NOW + 3600e3], seenAt: NOW - 5000, now: NOW - 5000 }) };
  markA.firmUntil = markA.until;   // what onLimit stores for a real hit
  const markB = FB.limitMark({ resets: [NOW + 1800e3], seenAt: NOW - 1000, now: NOW - 1000 });
  const accounts = [{ ...acc('a', 50), usage: { updatedAt: NOW, fiveHour: { pct: 50, resetsAt: NOW + 3600e3 } } }, acc('b', 100)];
  const r = FB.pickBackup({ choice: 'auto', current: 'b', accounts, marks: { a: markA, b: markB }, now: NOW });
  assert.equal(r.reason, 'allLimited');
  assert.equal(FB.pickBackup({ choice: 'auto', current: 'b', accounts, marks: { a: markA, b: markB }, now: NOW + 3601e3 }).id, 'a');
});
