import test from 'node:test';
import assert from 'node:assert';
import { flyoutPosition, stepIndex, FLYOUT_GAP, FLYOUT_MARGIN } from '../src/menu-flyout.mjs';

const view = { width: 1000, height: 700 };
const size = { width: 200, height: 150 };

test('opens to the right of the parent menu, aligned with the item', () => {
  const p = flyoutPosition({ top: 100, left: 10, right: 190 }, { left: 10, right: 190 }, size, view);
  assert.deepEqual(p, { left: 190 + FLYOUT_GAP, top: 96, side: 'right' });
});
test('flips to the left when the right side would overflow', () => {
  const p = flyoutPosition({ top: 100, left: 780, right: 960 }, { left: 780, right: 960 }, size, view);
  assert.equal(p.side, 'left');
  assert.equal(p.left, 780 - FLYOUT_GAP - 200);
});
test('stays on the right when neither side fits, clamped inside the window', () => {
  const p = flyoutPosition({ top: 0, left: 50, right: 150 }, { left: 50, right: 150 }, { width: 900, height: 100 }, { width: 400, height: 300 });
  assert.equal(p.side, 'right');
  assert.equal(p.left, 400 - 900 < FLYOUT_MARGIN ? FLYOUT_MARGIN : 0);
});
test('shifts up when it would run past the bottom, never above the top', () => {
  const low = flyoutPosition({ top: 650, left: 10, right: 190 }, { left: 10, right: 190 }, size, view);
  assert.equal(low.top, 700 - 150 - FLYOUT_MARGIN);
  const tall = flyoutPosition({ top: 10, left: 10, right: 190 }, { left: 10, right: 190 }, { width: 200, height: 900 }, view);
  assert.equal(tall.top, FLYOUT_MARGIN);
});
test('stepIndex skips disabled rows and wraps', () => {
  const en = [true, false, true];
  assert.equal(stepIndex(en, -1, 1), 0);
  assert.equal(stepIndex(en, 0, 1), 2);
  assert.equal(stepIndex(en, 2, 1), 0);
  assert.equal(stepIndex(en, 0, -1), 2);
  assert.equal(stepIndex(en, -1, -1), 2);
});
test('stepIndex returns -1 when nothing is enabled', () => {
  assert.equal(stepIndex([false, false], -1, 1), -1);
  assert.equal(stepIndex([], -1, 1), -1);
});
