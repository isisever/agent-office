// src/win-firewall.js: the app-side fallback that adds the "Agent Office P2P" rule with one elevated prompt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWinFirewall, addRuleArgs, RULE_NAME } = require('../src/win-firewall.js');

const mk = (codes, over = {}) => {
  const calls = [];
  const exec = async (file, args) => { calls.push([file, args]); return { code: codes[calls.length - 1] ?? 0 }; };
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wfw-')), 'state.json');
  const fw = createWinFirewall({ platform: 'win32', exec, execPath: 'C:\\Users\\a b\\Agent Office.exe', version: '1.0.0', stateFile, ...over });
  return { fw, calls, stateFile };
};

test('non-Windows is a no-op', async () => {
  const { fw, calls } = mk([], { platform: 'darwin' });
  assert.strictEqual(await fw.ensure(), 'noop');
  assert.strictEqual(calls.length, 0);
});

test('rule present: only the check runs', async () => {
  const { fw, calls } = mk([0]);
  assert.strictEqual(await fw.ensure(), 'present');
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0][1].slice(-1), [`name=${RULE_NAME}`]);
});

test('rule missing: one elevated add, with the installer rule spec, and not repeated this version', async () => {
  const { fw, calls } = mk([1, 0, 1, 1]);
  assert.strictEqual(await fw.ensure(), 'added');
  assert.strictEqual(calls.length, 2);
  const script = Buffer.from(calls[1][1][3], 'base64').toString('utf16le');
  assert.ok(script.includes('-Verb RunAs'));
  assert.ok(script.includes(addRuleArgs('C:\\Users\\a b\\Agent Office.exe')));
  assert.match(script, /profile=private,domain protocol=UDP/);
  assert.strictEqual(await fw.ensure(), 'skipped');   // still missing, but asked already
  assert.strictEqual(calls.length, 3);                // only the check ran again
});

test('declined UAC is remembered per version, a new version asks again', async () => {
  const a = mk([1, 1223, 1, 1, 1, 0]);
  assert.strictEqual(await a.fw.ensure(), 'declined');
  assert.strictEqual(await a.fw.ensure(), 'skipped');
  assert.strictEqual(a.calls.length, 3);
  const next = createWinFirewall({ platform: 'win32', exec: async (f, x) => { a.calls.push([f, x]); return { code: a.calls.length === 4 ? 1 : 0 }; }, execPath: 'x.exe', version: '1.0.1', stateFile: a.stateFile });
  assert.strictEqual(await next.ensure(), 'added');
});

test('an exec that throws never throws out of ensure', async () => {
  const fw = createWinFirewall({ platform: 'win32', exec: async () => { throw new Error('boom'); }, execPath: 'x', version: '1', stateFile: path.join(os.tmpdir(), 'wfw-none', 's.json') });
  assert.strictEqual(await fw.ensure(), 'skipped');
});
