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

test('openFolder: macOS reveals, Windows/Linux open; errors keep the OS text; a missing folder is refused', async () => {
  const calls = [];
  const shell = { showItemInFolder: (d) => calls.push(['show', d]), openPath: async (d) => { calls.push(['open', d]); return shell.err || ''; } };
  const isDir = (d) => d !== '/gone';
  assert.deepEqual(await OS.openFolder('/a', { shell, isDir, platform: 'darwin' }), { ok: true, error: '' });
  assert.deepEqual(await OS.openFolder('/a', { shell, isDir, platform: 'linux' }), { ok: true, error: '' });
  assert.deepEqual(calls, [['show', '/a'], ['open', '/a']]);
  shell.err = 'Permission denied';
  assert.deepEqual(await OS.openFolder('/a', { shell, isDir, platform: 'win32' }), { ok: false, error: 'Permission denied' });
  assert.deepEqual(await OS.openFolder('/gone', { shell, isDir, platform: 'darwin' }), { ok: false, error: 'missing' });
  assert.equal(calls.length, 3);
});
