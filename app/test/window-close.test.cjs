const test = require('node:test');
const assert = require('node:assert');
const { shouldHideOnClose } = require('../src/window-close.js');

test('macOS: a plain close hides the window and keeps the app', () => {
  assert.strictEqual(shouldHideOnClose({ platform: 'darwin' }), true);
});
test('macOS: a real quit, a pending kill or an update install lets the window close', () => {
  assert.strictEqual(shouldHideOnClose({ platform: 'darwin', appQuitting: true }), false);
  assert.strictEqual(shouldHideOnClose({ platform: 'darwin', quitting: true }), false);
  assert.strictEqual(shouldHideOnClose({ platform: 'darwin', installing: true }), false);
  assert.strictEqual(shouldHideOnClose({ platform: 'darwin', destroyed: true }), false);
});
test('Windows and Linux always close', () => {
  for (const platform of ['win32', 'linux']) assert.strictEqual(shouldHideOnClose({ platform }), false);
});
