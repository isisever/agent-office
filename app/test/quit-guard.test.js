'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createQuitGuard } = require('../src/quit-guard.js');

function make() {
  const clock = { t: 1000 };
  return { clock, g: createQuitGuard({ now: () => clock.t }) };
}

test('key repeat within 150 ms is ignored and does not count or quit', () => {
  const { clock, g } = make();
  g.press();
  for (let i = 0; i < 4; i++) { clock.t += 30; const r = g.press(); assert.strictEqual(r.quit, false); assert.strictEqual(r.count, 1); assert.strictEqual(r.ignored, true); }
  clock.t += 200;
  assert.strictEqual(g.press().count, 2);
});

test('three quick presses quit, the first two do not', () => {
  const { clock, g } = make();
  assert.deepStrictEqual(g.press(), { quit: false, count: 1, remaining: 2, needed: 3 });
  clock.t += 500;
  assert.deepStrictEqual(g.press(), { quit: false, count: 2, remaining: 1, needed: 3 });
  clock.t += 500;
  assert.strictEqual(g.press().quit, true);
});

test('a pause longer than the window resets the counter', () => {
  const { clock, g } = make();
  g.press(); clock.t += 100; g.press();
  clock.t += 2500;
  assert.strictEqual(g.count, 0);
  assert.deepStrictEqual(g.press(), { quit: false, count: 1, remaining: 2, needed: 3 });
});

test('the window is measured from the previous press, not the first', () => {
  const { clock, g } = make();
  g.press(); clock.t += 1500; g.press(); clock.t += 1500;
  assert.strictEqual(g.press().quit, true);
});

test('reset clears the count and the counter restarts after a quit', () => {
  const { clock, g } = make();
  g.press(); g.press(); g.reset();
  assert.strictEqual(g.press().count, 1);
  clock.t += 200; g.press(); clock.t += 200;
  assert.strictEqual(g.press().quit, true);
  clock.t += 200;
  assert.strictEqual(g.press().count, 1);
});
