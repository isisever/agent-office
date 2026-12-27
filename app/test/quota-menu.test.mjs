// The quota menu's pure helpers: node --test app/test/quota-menu.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { chipReading, resetTimer, onValueChange, chipVisible, levelOf, resetDuration, untilReset, windowsOf, blocksOf } from '../src/quota-menu.mjs';

const NOW = 1_800_000_000_000;
const H = 3600e3;
const acct = (id, five, week, extra = {}) => ({
  id, label: id, auth: { state: 'in' },
  usage: { fiveHour: five && { pct: five, resetsAt: NOW + 2 * H }, sevenDay: week && { pct: week, resetsAt: NOW + 30 * H }, updatedAt: NOW },
  ...extra,
});

test('chipReading: active account, then default, with both windows', () => {
  const list = [acct('default', 20, 62), acct('b', 41.6, 10)];
  const c = chipReading(list, 'b', NOW);
  assert.deepEqual([c.account.id, c.fiveHour.pct, c.week.pct, c.max], ['b', 42, 10, 42]);
  assert.equal(chipReading(list, null, NOW).account.id, 'default');
  assert.equal(chipReading([], null, NOW), null);
});

test('chipReading: a missing or expired window is unknown, never 0 %', () => {
  const none = chipReading([{ id: 'a', auth: { state: 'in' } }], 'a', NOW);
  assert.deepEqual([none.fiveHour, none.week, none.max], [null, null, null]);
  const past = chipReading([{ id: 'a', usage: { sevenDay: { pct: 38, resetsAt: NOW - 1 }, updatedAt: NOW - 9 } }], 'a', NOW);
  assert.deepEqual([past.week.pct, past.week.reset, past.max], [null, true, null]);
});

test('levelOf: thresholds at 80 and 95', () => {
  assert.equal(levelOf(null), 'normal');
  assert.equal(levelOf(79), 'normal');
  assert.equal(levelOf(80), 'warn');
  assert.equal(levelOf(94), 'warn');
  assert.equal(levelOf(95), 'crit');
  assert.equal(levelOf(100), 'crit');
});

test('resetDuration: compact h/m/d, empty when unknown or passed', () => {
  assert.equal(resetDuration(NOW + 2 * H + 10 * 60e3, NOW), '2h 10m');
  assert.equal(resetDuration(NOW + 45 * 60e3, NOW), '45m');
  assert.equal(resetDuration(NOW + 5e3, NOW), '1m');
  assert.equal(resetDuration(NOW + 2 * H, NOW), '2h');
  assert.equal(resetDuration(NOW + 27 * H, NOW), '1d 3h');
  assert.equal(resetDuration(NOW + 48 * H, NOW), '2d');
  assert.equal(resetDuration(NOW - 1, NOW), '');
  assert.equal(resetDuration(null, NOW), '');
  assert.equal(untilReset(undefined, NOW), null);
});

test('windowsOf: limited stop shows as a 100 % window unless a window is already full', () => {
  const lim = { fiveHour: { pct: 30, resetsAt: NOW + H }, limited: { resetsAt: NOW + H } };
  assert.deepEqual(windowsOf(lim, NOW).map((w) => w.key), ['fiveHour', 'limit']);
  const full = { fiveHour: { pct: 100, resetsAt: NOW + H }, limited: { resetsAt: NOW + H } };
  assert.deepEqual(windowsOf(full, NOW).map((w) => w.key), ['fiveHour']);
  assert.deepEqual(windowsOf(null, NOW), []);
});

test('blocksOf: active project account first, accounts without a reading left out', () => {
  const list = [acct('a', 10, 10), { id: 'x', label: 'x', auth: { state: 'in' } }, acct('b', 70, 20), { ...acct('c', 5, 5), auth: { state: 'out' } }];
  assert.deepEqual(blocksOf(list, 'b', NOW).map((b) => [b.id, b.active]), [['b', true], ['a', false]]);
  assert.deepEqual(blocksOf(list, null, NOW).map((b) => b.id), ['a', 'b']);
});

test('chipVisible: only while an account is logged in, with or without a reading', () => {
  assert.equal(chipVisible([]), false);
  assert.equal(chipVisible([{ id: 'a', auth: { state: 'out' } }]), false);
  assert.equal(chipVisible([{ id: 'a', auth: { state: 'checking' } }]), true);
  assert.equal(chipVisible([{ id: 'a', auth: { state: 'in' } }]), true);
  assert.equal(chipVisible([acct('a', 10, 10)]), true);
});

test('a re-check keeps an account counted by chipReading, blocksOf and chipVisible', () => {
  const a = acct('a', 50, 10, { auth: { state: 'checking' } });
  assert.equal(chipReading([a], null, NOW).max, 50);
  assert.equal(blocksOf([a], null, NOW).length, 1);
  assert.equal(chipVisible([a]), true);
  const out = { ...a, auth: { state: 'out' } };
  assert.equal(chipReading([out], null, NOW), null);
  assert.equal(blocksOf([out], null, NOW).length, 0);
});

test('chipReading: a limit stop with no windows, and the next reset to redraw at', () => {
  const c = chipReading([{ id: 'a', usage: { limited: { resetsAt: NOW + 500 }, updatedAt: NOW } }], 'a', NOW);
  assert.deepEqual([c.fiveHour, c.week, c.limit.pct, c.nextResetAt], [null, null, 100, NOW + 500]);
  const past = chipReading([{ id: 'a', usage: { sevenDay: { pct: 9, resetsAt: NOW - 1 }, updatedAt: NOW } }], 'a', NOW);
  assert.equal(past.nextResetAt, null);
});

test('resetTimer: one timer at a time, fired at the reset', () => {
  const set = [], cleared = [];
  const timer = resetTimer(() => {}, { set: (fn, ms) => set.push(ms), clear: (id) => cleared.push(id) });
  timer.schedule(NOW + 1000, NOW);
  timer.schedule(NOW + 5000, NOW);
  timer.schedule(null, NOW);
  assert.deepEqual([set, cleared], [[1000, 5000], [1, 2]]);
});

test('onValueChange: fires only when the current project changes', () => {
  const seen = [];
  const note = onValueChange((v) => seen.push(v));
  for (const id of ['a', 'a', 'b', 'b', 'a']) note(id);
  assert.deepEqual(seen, ['a', 'b', 'a']);
});
