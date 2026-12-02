// Team avatars (Phase 1): sanitizer, mascot id sync, photo re-encode cap and prune.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AV = require('../src/avatar-core.js');
const ST = require('../src/staff.js');

const H = 'a'.repeat(64);
const base = { id: 's-a1b2c3', name: 'Ayse', role: { preset: 'qa' }, projects: [] };

test('sanitizeAvatar keeps valid mascots and photos and drops everything else', () => {
  assert.deepEqual(AV.sanitizeAvatar({ kind: 'mascot', shape: 'star', color: 'teal', extra: 1 }), { kind: 'mascot', shape: 'star', color: 'teal' });
  assert.deepEqual(AV.sanitizeAvatar({ kind: 'photo', hash: H }), { kind: 'photo', hash: H });
  for (const bad of [null, 'x', {}, { kind: 'mascot', shape: 'dragon', color: 'teal' }, { kind: 'mascot', shape: 'star', color: 'plaid' }, { kind: 'photo', hash: '../x' }, { kind: 'photo', hash: H.toUpperCase() }, { kind: 'url', href: 'http://x' }]) assert.equal(AV.sanitizeAvatar(bad), null);
});

test('members: avatar is optional, sanitized, and old members keep working', () => {
  assert.equal('avatar' in ST.normalizeMember(base), false);
  assert.deepEqual(ST.normalizeMember({ ...base, avatar: { kind: 'mascot', shape: 'ghost', color: 'rose' } }).avatar, { kind: 'mascot', shape: 'ghost', color: 'rose' });
  assert.equal('avatar' in ST.normalizeMember({ ...base, avatar: { kind: 'mascot', shape: 'nope', color: 'rose' } }), false);
  const saved = ST.saveMember([], { ...base, id: undefined, avatar: { kind: 'photo', hash: H } }, {}, () => 's-111111');
  assert.deepEqual(saved.member.avatar, { kind: 'photo', hash: H });
});

test('mascot ids in avatar-core and avatars.mjs agree', async () => {
  const m = await import('../src/avatars.mjs');
  assert.deepEqual(m.MASCOT_SHAPES, AV.MASCOT_SHAPES);
  assert.deepEqual(Object.keys(m.MASCOT_COLORS), AV.MASCOT_COLORS);
  for (const shape of AV.MASCOT_SHAPES) for (const color of AV.MASCOT_COLORS) assert.match(m.mascotSvg({ shape, color }, 20), /^<svg .*<\/svg>$/);
  assert.equal(m.mascotSvg({ shape: 'x', color: 'sky' }), '');
});

// a fake image whose JPEG size shrinks with quality
const fakeImage = (sizeAt) => ({ isEmpty: () => false, resize(o) { this.o = o; return this; }, toJPEG: (q) => Buffer.alloc(sizeAt(q), q) });

test('encodePhoto: resizes to 256 square and lowers quality until <= 40 KB', () => {
  const img = fakeImage((q) => q * 1000);
  const r = AV.encodePhoto(img);
  assert.deepEqual([img.o.width, img.o.height], [256, 256]);
  assert.ok(r.bytes.length <= 40 * 1024);
  assert.equal(r.bytes[0], 40);   // the first quality step that fits (q=40 -> 40000 bytes)
  assert.equal(r.hash, AV.hashBytes(r.bytes));
});

test('encodePhoto: refuses when no quality fits, or the image is empty', () => {
  assert.equal(AV.encodePhoto(fakeImage(() => 50 * 1024)), null);
  assert.equal(AV.encodePhoto({ isEmpty: () => true }), null);
});

test('store and prune: unreferenced photos are deleted, referenced and foreign files stay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avs-'));
  try {
    const a = AV.storePhoto(dir, { hash: AV.hashBytes(Buffer.from('a')), bytes: Buffer.from('a') });
    const b = AV.storePhoto(dir, { hash: AV.hashBytes(Buffer.from('b')), bytes: Buffer.from('b') });
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    assert.ok(AV.photoExists(dir, a));
    assert.equal(AV.photoExists(dir, '../etc'), false);
    assert.equal(AV.prunePhotos(dir, [{ avatar: { kind: 'photo', hash: a } }, { avatar: { kind: 'mascot', shape: 'blob', color: 'sky' } }]), 1);
    assert.ok(AV.photoExists(dir, a));
    assert.equal(AV.photoExists(dir, b), false);
    assert.ok(fs.existsSync(path.join(dir, 'notes.txt')));
    assert.equal(AV.prunePhotos(path.join(dir, 'missing'), []), 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('prunePhotos with `only` keeps photos stored but not yet referenced', () => {
  const AV2 = require('../src/avatar-core.js'); const fs2 = require('node:fs'); const os2 = require('node:os'); const pa = require('node:path');
  const d = fs2.mkdtempSync(pa.join(os2.tmpdir(), 'av-'));
  const old = 'a'.repeat(64); const fresh = 'b'.repeat(64);
  fs2.writeFileSync(pa.join(d, `${old}.jpg`), 'x'); fs2.writeFileSync(pa.join(d, `${fresh}.jpg`), 'x');
  AV2.prunePhotos(d, [], { only: new Set([old]) });
  assert.equal(fs2.existsSync(pa.join(d, `${old}.jpg`)), false);
  assert.equal(fs2.existsSync(pa.join(d, `${fresh}.jpg`)), true);
});
