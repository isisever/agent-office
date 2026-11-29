// Windows stability helpers: shell choice, process-tree kill plan, ao-delegate launcher files, retrying rename.
const test = require('node:test');
const assert = require('node:assert/strict');
const OS = require('../src/platform.js');
const { renameRetry } = require('../src/sealed.js');

test('default shell on Windows is ComSpec, else cmd.exe, never /bin/bash', () => {
  assert.equal(OS.defaultShell({ ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, 'win32'), 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(OS.defaultShell({}, 'win32'), 'cmd.exe');
  assert.equal(OS.defaultShell({ SHELL: '/usr/bin/zsh' }, 'darwin'), '/usr/bin/zsh');
  assert.equal(OS.defaultShell({}, 'linux'), '/bin/bash');
});

test('kill plan: taskkill /T /F on Windows, the process group elsewhere', () => {
  assert.deepEqual(OS.killTreePlan(42, 'win32'), { file: 'taskkill', args: ['/pid', '42', '/T', '/F'] });
  assert.deepEqual(OS.killTreePlan(42, 'darwin'), { group: 42 });
  assert.deepEqual(OS.killTreePlan(42, 'linux'), { group: 42 });
});

test('ao-delegate launcher: sh script everywhere, a .cmd twin only on Windows', () => {
  const mac = OS.delegateLauncherFiles('/a/delegate-cli.js', 'darwin');
  assert.deepEqual(mac.map((f) => f.name), ['ao-delegate']);
  assert.equal(mac[0].content, '#!/bin/sh\nexec node "/a/delegate-cli.js" "$@"\n');
  const win = OS.delegateLauncherFiles('C:\\a\\delegate-cli.js', 'win32');
  assert.deepEqual(win.map((f) => f.name), ['ao-delegate', 'ao-delegate.cmd']);
  assert.equal(win[1].content, '@echo off\r\nnode "C:\\a\\delegate-cli.js" %*\r\n');
});

test('renameRetry retries transient Windows errors and throws the rest', () => {
  let n = 0;
  const flaky = { sleepMs() {}, renameSync() { if (++n < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
  renameRetry('a', 'b', flaky);
  assert.equal(n, 3);
  const bad = { sleepMs() {}, renameSync() { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); } };
  assert.throws(() => renameRetry('a', 'b', bad), { code: 'ENOENT' });
});
