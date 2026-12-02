// src/win-firewall.js: the app-side fallback that adds the "Agent Office P2P" rule with one elevated prompt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWinFirewall, addRuleArgs, rulePrograms, ruleCovers, skipReason, elevatedScript, RULE_NAME, UAC_DECLINED } = require('../src/win-firewall.js');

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
  assert.deepStrictEqual(calls[0][1].slice(-2), [`name=${RULE_NAME}`, 'verbose']);
});

test('rule missing: one elevated add, with the installer rule spec, and not repeated this version', async () => {
  const { fw, calls } = mk([1, 0, 1, 1]);
  assert.strictEqual(await fw.ensure(), 'added');
  assert.strictEqual(calls.length, 2);
  const script = Buffer.from(calls[1][1][3], 'base64').toString('utf16le');
  assert.ok(script.includes('-Verb RunAs'));
  const inner = Buffer.from(/'-EncodedCommand','([^']+)'/.exec(script)[1], 'base64').toString('utf16le');
  assert.ok(inner.includes(addRuleArgs('C:\\Users\\a b\\Agent Office.exe')));
  assert.match(inner, /profile=private,domain protocol=UDP/);
  assert.strictEqual(await fw.ensure(), 'skipped');   // still missing, but asked already
  assert.strictEqual(calls.length, 3);                // only the check ran again
});

test('declined UAC is remembered across updates: asked once, never again for a new version', async () => {
  const a = mk([1, 1223, 1, 1, 1, 0]);
  assert.strictEqual(await a.fw.ensure(), 'declined');
  assert.strictEqual(await a.fw.ensure(), 'skipped');
  assert.strictEqual(a.calls.length, 3);   // check, prompt, check
  const next = createWinFirewall({ platform: 'win32', exec: async (f, x) => { a.calls.push([f, x]); return { code: 1 }; }, execPath: 'C:\\x\\Agent Office.exe', version: '2.0.0', stateFile: a.stateFile });
  assert.strictEqual(await next.ensure(), 'skipped');
  assert.strictEqual(a.calls.length, 4, 'only the check ran; no second UAC prompt');
});

const VERBOSE = (program) => `Rule Name:                            Agent Office P2P\r\n----------------------------------------------------------------------\r\nEnabled:                              Yes\r\nDirection:                            In\r\nProfiles:                             Domain,Private\r\nProgram:                              ${program}\r\nProtocol:                             UDP\r\n`;

test('rulePrograms and ruleCovers: the rule must be for this exe, compared case-insensitively', () => {
  const exe = 'C:\\Users\\a b\\AppData\\Local\\Programs\\Agent Office\\Agent Office.exe';
  assert.deepStrictEqual(rulePrograms(VERBOSE(exe)), [exe]);
  assert.strictEqual(ruleCovers({ code: 0, out: VERBOSE(exe.toUpperCase()) }, exe), true);
  assert.strictEqual(ruleCovers({ code: 0, out: VERBOSE('C:\\Old\\Agent Office.exe') }, exe), false, 'stale rule for another install path');
  assert.strictEqual(ruleCovers({ code: 0, out: VERBOSE('C:\\Old\\Agent Office.exe') + VERBOSE(exe) }, exe), true, 'any matching rule is enough');
  assert.strictEqual(ruleCovers({ code: 1, out: '' }, exe), false);
  assert.strictEqual(ruleCovers({ code: 0 }, exe), true, 'no output to compare: the name alone counts');
});

test('a rule for another program path does not count: the add is requested again', async () => {
  const calls = [];
  const exec = async (f) => { calls.push(f); return f === 'netsh' ? { code: 0, out: VERBOSE('C:\\Old\\Agent Office.exe') } : { code: 0 }; };
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wfw-')), 'state.json');
  const fw = createWinFirewall({ platform: 'win32', exec, execPath: 'C:\\New\\Agent Office.exe', version: '1.0.0', stateFile });
  assert.strictEqual(await fw.ensure(), 'added');
  assert.deepStrictEqual(calls, ['netsh', 'powershell.exe']);
});

test('skipReason: declined is final, the same version is not retried, a new version after an add may ask', () => {
  assert.ok(skipReason({ result: 'declined', version: '1.0.0' }, '2.0.0'));
  assert.ok(skipReason({ result: 'added', version: '1.0.0' }, '1.0.0'));
  assert.strictEqual(skipReason({ result: 'added', version: '1.0.0' }, '2.0.0'), '');
  assert.strictEqual(skipReason({}, '1.0.0'), '');
});

test('an exec that throws never throws out of ensure', async () => {
  const fw = createWinFirewall({ platform: 'win32', exec: async () => { throw new Error('boom'); }, execPath: 'x', version: '1', stateFile: path.join(os.tmpdir(), 'wfw-none', 's.json') });
  assert.strictEqual(await fw.ensure(), 'skipped');
});

const exe = 'C:\\Users\\a b\\Agent Office.exe';

test('German-labeled output: a rule with our name and the same path is present, a clearly different clean path is not', () => {
  const de = (p) => `Regelname:                            Agent Office P2P\r\nAktiviert:                            Ja\r\nProgramm:                             ${p}\r\nProtokoll:                            UDP\r\n`;
  assert.strictEqual(ruleCovers({ code: 0, out: de(exe) }, exe), true);
  assert.strictEqual(ruleCovers({ code: 0, out: de('C:\\Old\\Agent Office.exe') }, exe), false);
  assert.strictEqual(ruleCovers({ code: 0, out: 'Regelname: Agent Office P2P\r\nAktiviert: Ja\r\n' }, exe), true, 'no parsable program line: by name');
});

test('garbled or non-ASCII path output never reads as a mismatch', () => {
  const user = 'C:\\Users\\Sava\u015f\\AppData\\Local\\Programs\\Agent Office\\Agent Office.exe';
  assert.strictEqual(ruleCovers({ code: 0, out: VERBOSE(user.replace('\u015f', '\ufffd')) }, user), true, 'replacement char from OEM decoding');
  assert.strictEqual(ruleCovers({ code: 0, out: VERBOSE(user.replace('\u015f', '?')) }, user), true);
  assert.strictEqual(ruleCovers({ code: 0, out: VERBOSE('C:\\Users\\Sava\u00fe\\x.exe') }, exe), true, 'garbled shown path');
});

test('the elevated script deletes the rule by name before adding it', () => {
  const script = elevatedScript(exe);
  const b64 = /'-EncodedCommand','([^']+)'/.exec(script)[1];
  const inner = Buffer.from(b64, 'base64').toString('utf16le');
  const del = inner.indexOf(`delete rule name="${RULE_NAME}"`);
  const add = inner.indexOf('add rule');
  assert.ok(del >= 0 && add > del, inner);
  assert.ok(inner.includes(addRuleArgs(exe)));
  assert.ok(script.includes(`exit ${UAC_DECLINED}`));
});

test('only a genuine UAC decline is remembered; a netsh failure retries next launch', async () => {
  const f = mk([1, 1]);   // check misses, elevated add fails with code 1
  assert.strictEqual(await f.fw.ensure(), 'failed');
  assert.strictEqual(fs.existsSync(f.stateFile), false, 'failure not stored');
  const again = createWinFirewall({ platform: 'win32', exec: async (file) => ({ code: file === 'netsh' ? 1 : 0 }), execPath: exe, version: '1.0.0', stateFile: f.stateFile });
  assert.strictEqual(await again.ensure(), 'added', 'retried');
  const d = mk([1, UAC_DECLINED]);
  assert.strictEqual(await d.fw.ensure(), 'declined');
  assert.strictEqual(JSON.parse(fs.readFileSync(d.stateFile, 'utf8')).result, 'declined');
});
