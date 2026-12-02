'use strict';
// Native input addon packaging helpers: fail-soft status and the binary verifier used by CI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { nativeStatus } = require('../src/rd-session.js');
const { detectBinary, verify } = require('../scripts/rd-input-verify.cjs');

test('nativeStatus: missing addon and unsupported platforms give a clear reason, never throw', () => {
  assert.match(nativeStatus({ platform: 'darwin', arch: 'x64', load: () => null }).reason, /^missing-module: rd_input\.node is not built for darwin-x64/);
  assert.match(nativeStatus({ platform: 'linux', load: () => ({}) }).reason, /^unsupported-platform/);
  const n = { move() {} };
  assert.deepEqual(nativeStatus({ platform: 'win32', load: () => n }), { native: n, reason: null });
});

function macho(cpu) { const b = Buffer.alloc(64); b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(cpu, 4); return b; }
function pe(machine) { const b = Buffer.alloc(128); b[0] = 0x4d; b[1] = 0x5a; b.writeUInt32LE(0x40, 0x3c); b.writeUInt32LE(0x4550, 0x40); b.writeUInt16LE(machine, 0x44); return b; }

test('detectBinary reads Mach-O and PE headers', () => {
  assert.deepEqual(detectBinary(macho(0x0100000c)), { platform: 'darwin', arch: 'arm64' });
  assert.deepEqual(detectBinary(macho(0x01000007)), { platform: 'darwin', arch: 'x64' });
  assert.deepEqual(detectBinary(pe(0x8664)), { platform: 'win32', arch: 'x64' });
  assert.equal(detectBinary(Buffer.from('not a binary at all, just text'.repeat(4))), null);
});

test('verify rejects a missing file and a wrong platform or arch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rdv-'));
  const f = path.join(dir, 'rd_input.node');
  assert.throws(() => verify({ platform: 'win32', arch: 'x64', file: f }), /missing/);
  fs.writeFileSync(f, macho(0x0100000c));
  assert.throws(() => verify({ platform: 'darwin', arch: 'x64', file: f }), /darwin-arm64, wanted darwin-x64/);
  assert.throws(() => verify({ platform: 'win32', arch: 'x64', file: f }), /wanted win32-x64/);
  const other = process.arch === 'arm64' ? 'x64' : 'arm64';
  fs.writeFileSync(f, macho(other === 'x64' ? 0x01000007 : 0x0100000c));
  assert.deepEqual(verify({ platform: 'darwin', arch: other, file: f }), { platform: 'darwin', arch: other, loaded: false });
  fs.rmSync(dir, { recursive: true, force: true });
});
