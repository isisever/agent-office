// The project context menu's file-manager entry: wording per OS (src/platform.js fileManagerLabelKey).
const test = require('node:test');
const assert = require('node:assert/strict');
const OS = require('../src/platform.js');

test('fileManagerLabelKey: Finder on macOS, Explorer on Windows, plain folder elsewhere', () => {
  assert.equal(OS.fileManagerLabelKey('darwin'), 'finder');
  assert.equal(OS.fileManagerLabelKey('win32'), 'explorer');
  assert.equal(OS.fileManagerLabelKey('linux'), 'folder');
  assert.equal(OS.fileManagerLabelKey('freebsd'), 'folder');
});
