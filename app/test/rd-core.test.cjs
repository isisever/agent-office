'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rd-core.js');
const C = require('../src/link-core.js');

test('frames round-trip across arbitrary chunking and reject oversize', () => {
  const r = new R.FrameReader();
  const wire = Buffer.concat([R.packFrame(R.FRAME.CLIP, 'héllo'), R.packFrame(R.FRAME.KF_REQUEST, Buffer.alloc(0))]);
  const out = [...r.push(wire.subarray(0, 3)), ...r.push(wire.subarray(3, 9)), ...r.push(wire.subarray(9))];
  assert.deepEqual(out.map((f) => f.type), [R.FRAME.CLIP, R.FRAME.KF_REQUEST]);
  assert.equal(out[0].payload.toString(), 'héllo');
  assert.throws(() => new R.FrameReader().push(Buffer.from([1, 0xff, 0xff, 0xff, 0xff])));
});
test('input packing round-trips incl. Turkish text; malformed input is null', () => {
  for (const e of [{ k: 'move', x: 100, y: 65535 }, { k: 'button', down: true, b: 2 }, { k: 'wheel', dx: -5, dy: 120 }, { k: 'key', down: false, code: 'KeyC', mods: 3 }, { k: 'text', text: 'çğıöşüİ' }]) {
    assert.deepEqual(R.unpackInput(R.packInput(e)), e);
  }
  assert.equal(R.unpackInput(Buffer.from([9])), null);
  assert.equal(R.unpackInput(Buffer.from([R.INPUT.MOVE, 1])), null);
  assert.equal(R.unpackInput(Buffer.from([R.INPUT.KEY, 1, 0, 9, 65])), null);
});
test('coordinates normalise and clamp; mixed DPI maps to physical pixels', () => {
  assert.deepEqual(R.normalizePoint(960, 540, 1920, 1080), { x: 32768, y: 32768 });
  assert.deepEqual(R.normalizePoint(-5, 5000, 1920, 1080), { x: 0, y: 65535 });
  assert.deepEqual(R.denormalizePoint(65535, 0, { x: 0, y: 0, w: 2880, h: 1800 }), { x: 2879, y: 0 });
  assert.deepEqual(R.normalizePoint(1, 1, 0, 0), { x: 0, y: 0 });
});
test('input limiter allows 1000/s then drops until the next second', () => {
  let t = 0; const l = new R.InputLimiter(() => t);
  let ok = 0; for (let i = 0; i < 1500; i++) if (l.take()) ok++;
  assert.equal(ok, 1000); t = 1000; assert.ok(l.take());
});
test('token proof binds token and both keys; wrong or truncated proofs fail', () => {
  const tok = 'ab'.repeat(32), c = 'cc'.repeat(32), s = 'dd'.repeat(32);
  const p = R.tokenProof(tok, c, s);
  assert.ok(R.checkProof(tok, c, s, p));
  assert.ok(!R.checkProof('ac'.repeat(32), c, s, p));
  assert.ok(!R.checkProof(tok, 'ee'.repeat(32), s, p));
  assert.ok(!R.checkProof(tok, c, s, p.subarray(1)));
});
test('key map and session state machine', () => {
  assert.equal(R.keyCodeFor('darwin', 'KeyC'), 8); assert.equal(R.keyCodeFor('win32', 'KeyC'), 0x43); assert.equal(R.keyCodeFor('win32', 'Nope'), null);
  const s = new R.RdSession('a', 'host');
  assert.ok(!s.to('live')); assert.ok(s.to('pending')); assert.ok(s.to('live')); assert.ok(s.to('ended', 'user')); assert.ok(!s.to('live'));
});
test('rd-* wire messages are validated', () => {
  const id = 'a1';
  assert.equal(C.validateMessage({ t: 'rd-open', id }).want.input, true);
  assert.equal(C.validateMessage({ t: 'rd-open', id: 'bad id' }), null);
  assert.equal(C.validateMessage({ t: 'rd-deny', id, reason: 'nope' }), null);
  assert.equal(C.validateMessage({ t: 'rd-deny', id, reason: 'no-accessibility' }).reason, 'no-accessibility');
  assert.equal(C.validateMessage({ t: 'rd-accept', id, server: 'zz', token: 'ab'.repeat(32), os: 'darwin' }), null);
  assert.ok(C.validateMessage({ t: 'rd-accept', id, server: 'ab'.repeat(32), token: 'cd'.repeat(32), os: 'linux' }) !== null);   // linux hosts are accepted
  assert.equal(C.validateMessage({ t: 'rd-end', id, reason: 'host-user' }).t, 'rd-end');
  assert.ok(C.CAPS.includes('rd') && C.OUR_CAPS.includes('rd'));
});

test('rd-end with an unknown reason from another version is mapped to error, not dropped', () => {
  const id = 'a'.repeat(16);
  assert.equal(C.validateMessage({ t: 'rd-end', id, reason: 'from-the-future' }).reason, 'error');
  assert.equal(C.validateMessage({ t: 'rd-end', id, reason: 'idle' }).reason, 'idle');
});
