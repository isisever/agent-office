import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortTitle, orderTabs, moveTab, mergeTitles, TITLE_CHARS } from '../src/tab-titles.mjs';

test('shortTitle keeps a short text as it is', () => {
  assert.equal(shortTitle('  Fix login\nbug '), 'Fix login bug');
  assert.equal(shortTitle(''), '');
  assert.equal(shortTitle(undefined), '');
});

test('shortTitle cuts at four words and about 24 characters', () => {
  assert.equal(shortTitle('add a tooltip to every tab'), 'add a tooltip to…');
  assert.equal(shortTitle('internationalization regression investigation'), 'internationalization…');
  const long = shortTitle('x'.repeat(60));
  assert.equal(Array.from(long).length, TITLE_CHARS);
  assert.ok(long.endsWith('…'));
});

test('orderTabs applies the saved order and appends new tabs without renumbering', () => {
  assert.deepEqual(orderTabs([1, 2, 3], undefined), [1, 2, 3]);
  assert.deepEqual(orderTabs([1, 2, 3, 4], [3, 9, 1]), [3, 1, 2, 4]);
});

test('moveTab drops a tab before or after another', () => {
  assert.deepEqual(moveTab([1, 2, 3], 3, 1, false), [3, 1, 2]);
  assert.deepEqual(moveTab([1, 2, 3], 1, 3, true), [2, 3, 1]);
  assert.deepEqual(moveTab([1, 2, 3], 2, 2, true), [1, 2, 3]);
  assert.deepEqual(moveTab([1, 2, 3], 7, 2, true), [1, 2, 3]);
});

test('the order survives a JSON round trip (what localStorage keeps)', () => {
  const saved = JSON.parse(JSON.stringify({ p: moveTab([1, 2, 3], 3, 1, false) }));
  assert.deepEqual(orderTabs([1, 2, 3], saved.p), [3, 1, 2]);
});

test('mergeTitles remembers, replaces and forgets titles', () => {
  const cached = { 1: { sessionId: 'a', title: 'One' }, 2: { sessionId: 'b', title: 'Two' }, 9: { sessionId: 'z', title: 'Gone' } };
  assert.deepEqual(mergeTitles(cached, [1, 2], {}), { 1: cached[1], 2: cached[2] });
  assert.deepEqual(mergeTitles(cached, [1, 2], { 1: { sessionId: 'c', title: '' }, 2: { sessionId: 'b', title: 'New' } }),
    { 2: { sessionId: 'b', title: 'New' } });
});
