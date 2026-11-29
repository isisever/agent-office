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
  assert.match(mac[0].content, /^#!\/bin\/sh\nELECTRON_RUN_AS_NODE=1 exec '[^']+' '\/a\/delegate-cli\.js' "\$@"\n$/);
  assert.doesNotMatch(mac[0].content, /exec node/);
  const win = OS.delegateLauncherFiles('C:\\a\\delegate-cli.js', 'win32', 'C:\\App\\Agent Office.exe');
  assert.deepEqual(win.map((f) => f.name), ['ao-delegate', 'ao-delegate.cmd']);
  assert.equal(win[1].content, '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"C:\\App\\Agent Office.exe" "C:\\a\\delegate-cli.js" %*\r\nexit /b %ERRORLEVEL%\r\n');
  assert.match(OS.delegateLauncherFiles('C:\\100%\\x.js', 'win32', 'C:\\App\\Agent Office.exe')[1].content, /100%%\\x\.js/);
});

test('Windows ao-delegate sh script runs the app exe as node, quoted for sh, cygpath when present', () => {
  const sh = OS.delegateLauncherFiles("C:\\App\\Bob's Office.exe".replace('Office', 'Office'), 'win32', "C:\\App\\Agent Office.exe")[0].content;
  assert.match(sh, /^#!\/bin\/sh\n/);
  assert.match(sh, /exe='C:\/App\/Agent Office\.exe'\n/);
  assert.match(sh, /cli='C:\/App\/Bob'\\''s Office\.exe'\n/);
  assert.match(sh, /command -v cygpath .*cygpath -u "\$exe".*cygpath -u "\$cli"/);
  assert.match(sh, /ELECTRON_RUN_AS_NODE=1 exec "\$exe" "\$cli" "\$@"\n$/);
  assert.doesNotMatch(sh, /exec node/);
});

test('renameRetry retries transient Windows errors and throws the rest', () => {
  let n = 0;
  const flaky = { platform: 'win32', sleepMs() {}, renameSync() { if (++n < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
  renameRetry('a', 'b', flaky);
  assert.equal(n, 3);
  let m = 0;
  const mac = { platform: 'darwin', sleepMs() { throw new Error('no wait'); }, renameSync() { m++; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
  assert.throws(() => renameRetry('a', 'b', mac), { code: 'EBUSY' });
  assert.equal(m, 1, 'no retry off Windows');
  const bad = { platform: 'win32', sleepMs() {}, renameSync() { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); } };
  assert.throws(() => renameRetry('a', 'b', bad), { code: 'ENOENT' });
});

test('dialogStartDir: the first existing of preferred and Desktop, else home (redirected or missing Desktop)', () => {
  const { dialogStartDir } = require('../src/platform.js');
  const has = (...ok) => (p) => ok.includes(p);
  assert.equal(dialogStartDir({ preferred: '/p', desktop: '/d', home: '/h', exists: has('/p', '/d') }), '/p');
  assert.equal(dialogStartDir({ preferred: '/p', desktop: '/d', home: '/h', exists: has('/d') }), '/d');
  assert.equal(dialogStartDir({ preferred: undefined, desktop: '/d', home: '/h', exists: has('/h') }), '/h');
  assert.equal(dialogStartDir({ desktop: '/d', home: '/h', exists: has() }), undefined);
  // real folders: a missing Desktop (HOME overridden) and a file are skipped
  const os = require('os'), fs = require('fs'), path = require('path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-dsd-'));
  fs.writeFileSync(path.join(tmp, 'f'), '');
  assert.equal(dialogStartDir({ preferred: path.join(tmp, 'f'), desktop: path.join(tmp, 'Desktop'), home: tmp }), tmp);
  fs.rmSync(tmp, { recursive: true, force: true });
});
