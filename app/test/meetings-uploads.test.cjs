'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createUploads } = require('../src/meetings/uploads.js');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const pid = (n) => `p-${String(n).padStart(8, '0')}-1234-1234-1234-123456789abc`;
const A = 'a'.repeat(64); const B = 'b'.repeat(64);

function fixture(t, limits, clock = { t: 1_000_000 }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-up-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const metas = new Map();
  const store = {
    create: (m) => { fs.mkdirSync(path.join(root, m.id), { recursive: true }); metas.set(m.id, { ...m }); return m; },
    get: (id) => metas.get(id) || null,
    update: (id, p) => { Object.assign(metas.get(id), p); return metas.get(id); },
    remove: (id) => { metas.delete(id); fs.rmSync(path.join(root, id), { recursive: true, force: true }); },
    dirOf: (id) => { if (!/^p-[0-9a-f-]{36}$/.test(id)) throw new Error('bad id'); return path.join(root, id); },
    list: () => [...metas.values()].map((m) => ({ id: m.id, state: m.state })),
  };
  const up = createUploads({ store, now: () => clock.t, limits });
  const begin = (pub, mid, chunk, body, extra = {}) => up.begin(pub, { mid, title: 'T', createdAt: 1, chunk, size: body.length, sha256: sha(body), ext: 'm4a', ...extra });
  return { root, store, up, begin, clock, metas };
}
const data = (up, pub, mid, chunk, off, buf) => up.data(pub, { mid, chunk, off, data: buf.toString('base64') });

test('resume from have, checksum mismatch, sequential offsets, done queues the meeting', (t) => {
  const f = fixture(t); const body = crypto.randomBytes(1000); const m = pid(1);
  assert.deepEqual(f.begin(A, m, 1, body), { ok: true, have: 0 });
  assert.equal(data(f.up, A, m, 1, 0, body.subarray(0, 400)).ok, true);
  assert.deepEqual(data(f.up, A, m, 1, 500, body.subarray(500, 600)), { ok: false, reason: 'offset', have: 400 });   // sparse write
  assert.equal(data(f.up, A, m, 1, 0, body.subarray(0, 100)).reason, 'offset');                                       // overlap
  assert.deepEqual(f.begin(A, m, 1, body), { ok: true, have: 400 });                                                  // idempotent mid + resume
  assert.equal(f.metas.size, 1);
  assert.equal(data(f.up, A, m, 1, 400, body.subarray(400)).ok, true);
  assert.equal(f.up.end(A, { mid: m, chunk: 1 }).ok, true);
  assert.deepEqual(f.up.done(A, { mid: m, chunks: 2, durationMs: 5 }), { ok: false, reason: 'missing' });
  const bad = Buffer.from(body); bad[0] ^= 1;
  f.begin(A, m, 2, body); data(f.up, A, m, 2, 0, bad);
  assert.equal(f.up.end(A, { mid: m, chunk: 2 }).reason, 'checksum');
  assert.ok(!fs.existsSync(path.join(f.root, m, 'phone', 'chunk-0002.m4a.part')));   // deleted
  f.begin(A, m, 2, body); data(f.up, A, m, 2, 0, body); f.up.end(A, { mid: m, chunk: 2 });
  assert.equal(f.up.done(A, { mid: m, chunks: 2, durationMs: 5 }).ok, true);
  assert.equal(f.metas.get(m).state, 'queued');
  assert.equal(f.up.done(A, { mid: m, chunks: 2, durationMs: 5 }).ok, true);   // repeat is fine
});

test('chunk <= 999, per-meeting 200 MB cap, 3 open per device, 1 GB pending cap', (t) => {
  const f = fixture(t); const b = Buffer.from('x');
  assert.equal(f.begin(A, pid(1), 1000, b).reason, 'bad-request');
  assert.equal(f.begin(A, pid(1), 999, b).ok, true);
  assert.equal(f.up.begin(A, { mid: pid(1), title: 'T', createdAt: 1, chunk: 1, size: 200 * 1024 * 1024 + 1, sha256: sha(b), ext: 'm4a' }).reason, 'too-large');
  f.begin(A, pid(2), 1, b); f.begin(A, pid(3), 1, b);
  assert.equal(f.begin(A, pid(4), 1, b).reason, 'limit');
  assert.equal(f.begin(B, pid(4), 1, b).ok, true, 'the cap is per device');
  const g = fixture(t, { maxPendingBytes: 100 });
  assert.equal(g.up.begin(A, { mid: pid(1), title: 'T', createdAt: 1, chunk: 1, size: 60, sha256: sha(b), ext: 'm4a' }).ok, true);
  g.up.data(A, { mid: pid(1), chunk: 1, off: 0, data: Buffer.alloc(60).toString('base64') });
  assert.equal(g.up.begin(B, { mid: pid(2), title: 'T', createdAt: 1, chunk: 1, size: 60, sha256: sha(b), ext: 'm4a' }).reason, 'limit');
});

test('device A cannot touch the meeting of device B', (t) => {
  const f = fixture(t); const body = Buffer.from('hello world'); const m = pid(7);
  f.begin(A, m, 1, body);
  assert.equal(f.begin(B, m, 1, body).reason, 'forbidden');
  assert.equal(data(f.up, B, m, 1, 0, body).reason, 'missing');
  assert.equal(f.up.end(B, { mid: m, chunk: 1 }).reason, 'missing');
  assert.equal(f.up.done(B, { mid: m, chunks: 1, durationMs: 1 }).reason, 'forbidden');
  assert.equal(f.metas.get(m).device, A);
});

test('idle partial uploads are removed after 24 h', (t) => {
  const f = fixture(t); const body = Buffer.from('abcdef'); const m = pid(9);
  f.begin(A, m, 1, body); data(f.up, A, m, 1, 0, body.subarray(0, 3));
  assert.deepEqual(f.up.sweepIdle(), []);
  const future = Date.now() + 25 * 3600 * 1000;
  const g = createUploads({ store: f.store, now: () => future });
  assert.deepEqual(g.sweepIdle(), [m]);
  assert.equal(f.metas.size, 0);
});

test('done calls onDone with the meeting id; begin keeps the phone createdAt', (t) => {
  const f = fixture(t);
  const seen = [];
  const up = createUploads({ store: f.store, now: () => f.clock.t, onDone: (mid) => seen.push(mid) });
  const m = pid(7);
  const body = Buffer.from('chunk-one');
  assert.equal(up.begin(A, { mid: m, title: 'T', createdAt: 42, chunk: 1, size: body.length, sha256: sha(body), ext: 'm4a' }).ok, true);
  assert.equal(up.hasOpen(m), true);
  assert.equal(f.metas.get(m).now, 42);
  assert.equal(up.data(A, { mid: m, chunk: 1, off: 0, data: body.toString('base64') }).ok, true);
  assert.equal(up.end(A, { mid: m, chunk: 1 }).ok, true);
  assert.equal(up.done(A, { mid: m, chunks: 1, durationMs: 5 }).ok, true);
  assert.deepEqual(seen, [m]);
  assert.equal(up.hasOpen(m), false);
});

test('done prunes chunks above the declared count; a probe begin without bytes goes stale', (t) => {
  const clock = { t: 1_000_000 };
  const f = fixture(t, undefined, clock);
  const m = pid(8);
  const body = Buffer.from('one');
  assert.equal(f.begin(A, m, 1, body).ok, true);
  assert.equal(f.up.hasOpen(m), true);
  clock.t += 121000;
  assert.equal(f.up.hasOpen(m), false);   // probe: no bytes, idle for over 2 minutes
  assert.equal(data(f.up, A, m, 1, 0, body).ok, true);
  assert.equal(f.up.end(A, { mid: m, chunk: 1 }).ok, true);
  const dir = path.join(f.root, m, 'phone');
  fs.writeFileSync(path.join(dir, 'chunk-0002.m4a'), 'stray');
  assert.equal(f.up.done(A, { mid: m, chunks: 1, durationMs: 5 }).ok, true);
  assert.deepEqual(fs.readdirSync(dir), ['chunk-0001.m4a']);
});
