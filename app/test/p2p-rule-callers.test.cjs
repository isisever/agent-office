'use strict';
// The Windows firewall prompt (ensureFirewall) is requested when a P2P permission is switched ON, never when switched OFF.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Link } = require('../src/link.js');

const safe = {
  isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain',
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
  decryptString: (b) => Buffer.from(String(b).slice(4), 'base64').toString(),
};

function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-p2prule-'));
  const realSwarm = Link.prototype.ensureSwarm;
  const realError = console.error;
  Link.prototype.ensureSwarm = function () { return null; };   // no network
  console.error = () => {};
  t.after(() => { Link.prototype.ensureSwarm = realSwarm; console.error = realError; fs.rmSync(dir, { recursive: true, force: true }); });
  const w = { handlers: {}, asked: 0 };
  const { setupLink } = require('../src/link-host.js');
  w.host = setupLink({
    app: { getPath: () => dir, getVersion: () => '1.2.0' }, safeStorage: safe,
    ipcMain: { handle: (ch, fn) => { w.handlers[ch] = fn; } }, send: () => {}, notify: () => {}, T: (k) => k,
    loginOf: () => 'in', reportsDir: path.join(dir, 'r'), projects: () => [], tabState: () => 'gone', type: () => {},
    ensureFirewall: async () => { w.asked++; },
  });
  w.host.devices();
  return w;
}

for (const ch of ['link:setAllowRemoteDesktop', 'link:setAllowHandoff', 'link:setAllowAccounts']) {
  test(`${ch}: ON asks for the firewall rule, OFF does not`, async (t) => {
    const w = boot(t);
    await w.handlers[ch]({}, 'nobody', false);
    assert.equal(w.asked, 0);
    await w.handlers[ch]({}, 'nobody', true);
    assert.equal(w.asked, 1);
  });
}
