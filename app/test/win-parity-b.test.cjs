// Windows parity batch B: shell fallback, piped claude spawn (probe + one-shot), --json-schema, attach pickers.
const test = require('node:test');
const assert = require('node:assert/strict');
const OS = require('../src/platform.js');
const RW = require('../src/role-wizard.js');

test('defaultShell on win32 ignores a POSIX $SHELL (Git Bash) and uses ComSpec', () => {
  assert.equal(OS.defaultShell({ SHELL: '/usr/bin/bash', ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, 'win32'), 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(OS.defaultShell({ SHELL: '/usr/bin/bash' }, 'win32'), 'cmd.exe');
  assert.equal(OS.defaultShell({ SHELL: '/usr/bin/fish' }, 'linux'), '/usr/bin/fish');
  assert.equal(OS.defaultShell({}, 'darwin'), '/bin/zsh');
});

test('pipedClaudeSpawn: login shell off Windows, resolved claude command on Windows', () => {
  const base = { shellFile: '/bin/zsh', script: 'exec claude "$@"', args: ['-p', '--x'] };
  for (const platform of ['darwin', 'linux']) {
    const p = OS.pipedClaudeSpawn({ ...base, platform });
    assert.deepEqual(p, { file: '/bin/zsh', args: ['-l', '-i', '-c', 'exec claude "$@"', 'claude', '-p', '--x'], windowsVerbatimArguments: false, windowsHide: false, detached: true });
  }
  const winCommand = { file: 'cmd.exe', args: ['/d', '/s', '/c', '"claude.cmd -p"'], verbatim: true };
  const w = OS.pipedClaudeSpawn({ ...base, platform: 'win32', shellFile: 'cmd.exe', winCommand });
  assert.deepEqual(w, { file: 'cmd.exe', args: winCommand.args, windowsVerbatimArguments: true, windowsHide: true, detached: false });
  assert.equal(OS.pipedClaudeSpawn({ ...base, platform: 'win32', winCommand: null }), null, 'no claude on Windows: no spawn, never /bin/zsh');
});

test('jsonSchemaArgs passes the role-wizard schema on every OS and drops only cmd-unsafe JSON on Windows', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    assert.deepEqual(OS.jsonSchemaArgs(RW.SCHEMA, platform), ['--json-schema', JSON.stringify(RW.SCHEMA)]);
  }
  for (const bad of [{ a: '100%' }, { a: '^' }, { a: 'hi!' }]) {
    assert.deepEqual(OS.jsonSchemaArgs(bad, 'win32'), [], JSON.stringify(bad));
    assert.equal(OS.jsonSchemaArgs(bad, 'linux').length, 2);
  }
});

test('the schema survives the .cmd shim command line: quotes are doubled inside one quoted argument', () => {
  const [flag, json] = OS.jsonSchemaArgs(RW.SCHEMA, 'win32');
  const cmd = OS.windowsCommand('C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd', ['-p', flag, json], {});
  const line = cmd.args[3];
  assert.ok(cmd.verbatim && line.startsWith('"') && line.endsWith('"'));
  const inner = line.slice(1, -1);
  // undo cmdQuote on the schema argument: strip the wrapping quotes, un-double the inner ones
  const quoted = inner.slice(inner.indexOf('--json-schema ') + '--json-schema '.length);
  assert.ok(quoted.startsWith('"') && quoted.endsWith('"'));
  assert.equal(quoted.slice(1, -1).replace(/""/g, '"'), json);
  // between the doubled quotes no lone quote may toggle cmd.exe's quote state
  assert.equal(quoted.slice(1, -1).replace(/""/g, '').includes('"'), false);
});

test('attachDialogProperties: macOS keeps one combined dialog, Windows gets a separate folder dialog', () => {
  assert.deepEqual(OS.attachDialogProperties('darwin'), ['openFile', 'openDirectory', 'multiSelections']);
  assert.deepEqual(OS.attachDialogProperties('win32'), ['openFile', 'multiSelections']);
  assert.deepEqual(OS.attachDialogProperties('linux', 'files'), ['openFile', 'multiSelections']);
  assert.deepEqual(OS.attachDialogProperties('win32', 'folder'), ['openDirectory', 'multiSelections']);
});

test('attach-folder strings exist in en and tr and the preload forwards the kind', () => {
  const fs = require('fs');
  const path = require('path');
  for (const lang of ['en', 'tr']) {
    const L = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', `${lang}.json`), 'utf8'));
    assert.ok(L.chat.attachFolder && L.main.chatPickFolder, lang);
  }
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), /pick: \(id, wantImages, kind\)/);
});
