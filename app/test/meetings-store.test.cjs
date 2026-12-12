// Meetings store: node --test app/test/meetings-store.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, isValidId, newMacId } = require('../src/meetings/store.js');
const wav = require('../src/meetings/wav.js');

const mk = () => createStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-store-')), 'meetings'));

test('ids: strict regexes', () => {
  assert.ok(isValidId('m-20261211-101530-ab12'));
  assert.ok(isValidId('p-123e4567-e89b-12d3-a456-426614174000'));
  assert.ok(/^m-\d{8}-\d{6}-[0-9a-f]{4}$/.test(newMacId()));
  for (const bad of ['', '..', 'm-20261211-101530-AB12', 'm-20261211-101530-ab123', '../m-20261211-101530-ab12', 'm-20261211-101530-ab12/x', 'a:b', null, undefined, 5, 'p-xyz']) assert.equal(isValidId(bad), false, String(bad));
});

test('dirOf throws on bad ids and resolves good ones under the root', () => {
  const s = mk();
  for (const bad of ['..', '../x', 'm:1', '', 'm-1']) assert.throws(() => s.dirOf(bad), /invalid meeting id/);
  assert.equal(s.dirOf('m-20261211-101530-ab12'), path.join(s.root, 'm-20261211-101530-ab12'));
});

test('create: folder 0700, meta.json 0600 with the spec fields', () => {
  const s = mk();
  const m = s.create({ title: 'Weekly', prompt: 'Foo, Bar', now: Date.UTC(2026, 11, 11, 10, 0, 0) });
  assert.match(m.id, /^m-/);
  assert.equal(fs.statSync(s.dirOf(m.id)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(s.dirOf(m.id), 'meta.json')).mode & 0o777, 0o600);
  assert.deepEqual([m.v, m.state, m.source, m.lang, m.channels], [1, 'recording', 'mac', 'auto', ['mic', 'system']]);
  assert.deepEqual(m.speakers, {}); // no English defaults stored: the UI localizes
  assert.deepEqual(s.get(m.id), m);
  const p = s.create({ source: 'phone' });
  assert.match(p.id, /^p-/);
  assert.deepEqual([p.state, p.channels], ['uploading', ['phone']]);
});

test('update: atomic merge, keeps the id and file mode, no temp file left; unknown id gives null', () => {
  const s = mk();
  const m = s.create({ title: 'a' });
  const n = s.update(m.id, { title: 'b', id: 'm-20000101-000000-0000', state: 'queued' });
  assert.equal(n.id, m.id);
  assert.equal(s.get(m.id).title, 'b');
  assert.equal(fs.statSync(path.join(s.dirOf(m.id), 'meta.json')).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(s.dirOf(m.id)), ['meta.json']);
  assert.equal(s.update('m-20000101-000000-0000', { title: 'x' }), null);
  s.update(m.id, (cur) => ({ ...cur, title: 'fn' }));
  assert.equal(s.get(m.id).title, 'fn');
});

test('list: newest first; remove deletes the folder', () => {
  const s = mk();
  const a = s.create({ now: 1000 });
  const b = s.create({ now: 2000 });
  assert.deepEqual(s.list().map((m) => m.id), [b.id, a.id]);
  assert.equal(s.remove(a.id), true);
  assert.equal(s.remove(a.id), false);
  assert.deepEqual(s.list().map((m) => m.id), [b.id]);
  assert.equal(s.get(a.id), null);
});

test('recoverAll: recording/paused become queued with repaired WAVs; empty ones fail; ready is untouched', () => {
  const s = mk();
  const rec = s.create({ title: 'crashed' });
  const w = wav.createWriter(path.join(s.dirOf(rec.id), 'mic.wav'));
  w.append(Buffer.alloc(64000));   // 2 s, never finalized
  const empty = s.create({ title: 'empty' });
  s.update(empty.id, { state: 'paused' });
  const done = s.create({ title: 'done' });
  s.update(done.id, { state: 'ready' });
  const got = s.recoverAll().sort();
  assert.deepEqual(got, [rec.id, empty.id].sort());
  const r = s.get(rec.id);
  assert.deepEqual([r.state, r.durationMs, r.channels], ['queued', 2000, ['mic']]);
  assert.ok(r.endedAt > 0);
  assert.equal(fs.readFileSync(path.join(s.dirOf(rec.id), 'mic.wav')).readUInt32LE(40), 64000);
  const e = s.get(empty.id);
  assert.deepEqual([e.state, e.error], ['failed', 'no-audio']);
  assert.equal(s.get(done.id).state, 'ready');
  assert.deepEqual(s.recoverAll(), []);
  w.finalize();
});

test('create tolerates a leftover folder without meta.json (EEXIST after a crash) but not one with a meta', () => {
  const s = mk();
  const id = 'm-20261211-100000-ab12';
  fs.mkdirSync(s.dirOf(id), { recursive: true });
  assert.equal(s.create({ id }).id, id);
  assert.throws(() => s.create({ id }), /EEXIST/);
});
