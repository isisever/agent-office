// The Windows installer opens a fixed-name inbound firewall rule for the installed exe (P2P), idempotently, and
// removes it on uninstall. Checks the .nsh text and that the builder config references it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '..');
const pkg = require('../package.json');
const nsh = fs.readFileSync(path.join(APP, 'build', 'installer.nsh'), 'utf8');
const RULE = 'name="Agent Office P2P"';

test('installer.nsh: add and delete use the fixed rule name', () => {
  assert.match(nsh, new RegExp(`netsh advfirewall firewall add rule ${RULE}`));
  assert.match(nsh, new RegExp(`netsh advfirewall firewall delete rule ${RULE}`));
  assert.match(nsh, /dir=in action=allow/);
  assert.match(nsh, /profile=private,domain/);
  assert.doesNotMatch(nsh, /profile=[^\s]*public/);
});

test('installer.nsh: rule targets the real exe name and is delete-then-add', () => {
  assert.ok(nsh.includes(`program="$INSTDIR\\${pkg.build.productName}.exe"`));
  const install = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macro customUnInstall'));
  assert.ok(install.indexOf('agentOfficeFirewallDelete') < install.indexOf('add rule'));
  assert.ok(nsh.slice(nsh.indexOf('!macro customUnInstall')).includes('agentOfficeFirewallDelete'));
});

test('installer.nsh: skipped without elevation', () => {
  assert.ok(nsh.includes('IsUserAnAdmin'));
  assert.match(nsh, /not elevated/);
});

test('builder config references the .nsh (package.json and the win config)', () => {
  assert.strictEqual(pkg.build.nsis.include, 'build/installer.nsh');
  assert.ok(fs.existsSync(path.join(APP, pkg.build.nsis.include)));
  const cfg = require('../scripts/win-builder-config.cjs');
  assert.strictEqual(cfg.nsis.include, 'build/installer.nsh');
});

test('installer.nsh: uninstall always tries the delete and logs a clear line when it cannot', () => {
  const un = nsh.slice(nsh.indexOf('!macro customUnInstall'));
  assert.ok(un.includes('agentOfficeFirewallDelete'));
  assert.doesNotMatch(un, /IsUserAnAdmin/, 'no elevation gate: it tries, and never prompts');
  assert.match(un, /could not remove the Agent Office P2P rule/);
  assert.match(un, /elevated/);
});
