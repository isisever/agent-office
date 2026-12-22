'use strict';
// Handoff v2: chunked file streaming, record pack, delta-bundle selection, offer validation. No network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const S = require('../src/handoff-stream.js');
const H = require('../src/handoff.js');
const C = require('../src/link-core.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ho2-'));
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

test('readChunks + ChunkSink round trip, bad seq, too large, sha mismatch', async () => {
  const d = tmp(); const src = path.join(d, 'a'); fs.writeFileSync(src, crypto.randomBytes(100_000));
  const fsrc = await S.fileSource(src);
  const sink = new S.ChunkSink(path.join(d, 'b'), fsrc.size, fsrc.sha);
  for await (const c of S.readChunks(src, 32768)) assert.strictEqual(sink.write(c.seq, c.data), 'ok');
  assert.ok(sink.finish());
  assert.deepStrictEqual(fs.readFileSync(path.join(d, 'b')), fs.readFileSync(src));
  const s2 = new S.ChunkSink(path.join(d, 'c'), 10, fsrc.sha);
  assert.strictEqual(s2.write(1, Buffer.alloc(1)), 'bad-seq');
  assert.strictEqual(s2.write(0, Buffer.alloc(11)), 'too-large');
  assert.strictEqual(s2.write(0, Buffer.alloc(10)), 'ok');
  assert.strictEqual(s2.finish(), false);
  s2.discard(); assert.ok(!fs.existsSync(path.join(d, 'c')));
  fs.rmSync(d, { recursive: true, force: true });
});

test('writeRecords / readRecords round trip', async () => {
  const d = tmp(); const f = path.join(d, 'x'); fs.writeFileSync(f, 'hello');
  await S.writeRecords(path.join(d, 'p.gz'), [{ header: { kind: 'meta', size: 0 } }, { header: { kind: 'file', rel: 'x', size: 5 }, file: f }]);
  const seen = [];
  await S.readRecords(path.join(d, 'p.gz'), async (h, body) => { seen.push([h.kind, h.kind === 'file' ? (await body()).toString() : null]); });
  assert.deepStrictEqual(seen, [['meta', null], ['file', 'hello']]);
  fs.rmSync(d, { recursive: true, force: true });
});

test('delta bundle is chosen when the remote has the base, and is smaller than the full bundle', async () => {
  const d = tmp(); const bare = path.join(d, 'remote.git'); const w = path.join(d, 'w');
  fs.mkdirSync(w); sh(d, 'init', '-q', '--bare', bare); sh(w, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(w, 'big.bin'), crypto.randomBytes(2_000_000));
  sh(w, 'add', '-A'); sh(w, 'commit', '-qm', 'base'); sh(w, 'remote', 'add', 'origin', bare); sh(w, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(w, 'small.txt'), 'wip');
  const snap = H.snapshotWip(w);
  assert.ok(H.remoteHasBase(snap));
  const delta = await H.prepareCodeV2(snap, d);
  const full = await H.prepareCodeV2(snap, d, { forceFull: true });
  assert.strictEqual(delta.mode, 'delta'); assert.strictEqual(full.mode, 'bundle');
  assert.ok(delta.bundle.size < full.bundle.size / 10);
  assert.deepStrictEqual(await H.prepareCodeV2(snap, d, { forceFull: true, maxBundle: 10 }), { reason: 'too-large' });
  assert.strictEqual(sh(bare, 'branch', '--list', 'agent-office/*'), '');   // never pushed
  fs.rmSync(d, { recursive: true, force: true });
});

test('delta receive: a bundle whose prerequisites are missing maps to remote-fetch-failed and leaves nothing behind', async () => {
  const d = tmp(); const bare = path.join(d, 'remote.git'); const w = path.join(d, 'w'); const other = path.join(d, 'other');
  fs.mkdirSync(w); sh(d, 'init', '-q', '--bare', bare); sh(w, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(w, 'a.txt'), 'base'); sh(w, 'add', '-A'); sh(w, 'commit', '-qm', 'base');
  sh(w, 'remote', 'add', 'origin', bare); sh(w, 'push', '-q', '-u', 'origin', 'main');
  fs.writeFileSync(path.join(w, 'a.txt'), 'unpushed'); sh(w, 'commit', '-qam', 'unpushed');
  const snap = H.snapshotWip(w);
  assert.ok(H.remoteHasBase(snap));
  const delta = await H.prepareCodeV2(snap, d);
  assert.strictEqual(delta.mode, 'delta');
  // the "remote" the receiver fetches from is an unrelated, empty repository: the bundle's prerequisite is absent
  const empty = path.join(d, 'empty.git'); sh(d, 'init', '-q', '--bare', empty);
  const g = { mode: 'delta', wip: snap.wip, base: snap.base, remote: empty, branch: 'main' };
  await assert.rejects(H.receiveCode(other, g, delta.bundle.file), /remote-fetch-failed/);
  assert.ok(!fs.existsSync(other), 'the folder created for the failed attempt is removed');
  // an existing repository keeps its own state: no leftover remote-tracking refs
  fs.mkdirSync(other); sh(other, 'init', '-q', '-b', 'main'); sh(other, 'remote', 'add', 'origin', empty);
  await assert.rejects(H.receiveCode(other, g, delta.bundle.file), /remote-fetch-failed/);
  assert.strictEqual(sh(other, 'for-each-ref', 'refs/remotes/agent-office-remote/'), '');
  fs.rmSync(d, { recursive: true, force: true });
});

test('no remote: full bundle', async () => {
  const d = tmp(); sh(d, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(d, 'a'), '1'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'x');
  const snap = H.snapshotWip(d); assert.strictEqual(H.remoteHasBase(snap), false);
  assert.strictEqual((await H.prepareCodeV2(snap, os.tmpdir())).mode, 'bundle');
  fs.rmSync(d, { recursive: true, force: true });
});

test('ceilings: v2 raises them, legacy unchanged', () => {
  assert.ok(C.MAX_BUNDLE_V2 > 1024 ** 3 && C.MAX_PACK_V2 > C.MAX_PACK);
  assert.strictEqual(C.MAX_BUNDLE, 200 * 1024 * 1024);
  assert.ok(C.HANDOFF_REASONS.includes('peer-outdated') && C.HANDOFF_REASONS.includes('remote-fetch-failed') && C.HANDOFF_REASONS.includes('disk-full'));
  assert.ok(C.CAPS.includes('ho2'));
});
