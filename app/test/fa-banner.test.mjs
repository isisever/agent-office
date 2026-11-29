import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowFullAccessBanner, markShown, readShown, STORE_KEY } from '../src/fa-banner.mjs';

test('shows once when Full access is turned on in a chat', () => {
  assert.equal(shouldShowFullAccessBanner('bypassPermissions', 'c1', []), true);
  assert.equal(shouldShowFullAccessBanner('bypassPermissions', 'c1', ['c2']), true);
});
test('does not show again for the same chat, other modes, or no chat id', () => {
  assert.equal(shouldShowFullAccessBanner('bypassPermissions', 'c1', markShown([], 'c1')), false);
  assert.equal(shouldShowFullAccessBanner('auto', 'c1', []), false);
  assert.equal(shouldShowFullAccessBanner('bypassPermissions', '', []), false);
});
test('markShown is idempotent and bounded; readShown survives bad data', () => {
  assert.deepEqual(markShown(['a'], 'a'), ['a']);
  assert.equal(markShown(Array.from({ length: 600 }, (_, i) => `x${i}`), 'n').length, 500);
  assert.deepEqual(readShown({ getItem: () => '{bad' }), []);
  assert.deepEqual(readShown({ getItem: (k) => (k === STORE_KEY ? '["a",1]' : null) }), ['a']);
  assert.deepEqual(readShown(null), []);
});
