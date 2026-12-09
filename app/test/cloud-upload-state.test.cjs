const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const J = require('../src/cloud-job.js');
const CB = require('../src/cloud-backup.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cus-'));

test('uploadBytes counts whole uploaded files and skips non-iCloud ones', () => {
  const files = new Map([['a', [{ path: '/a1', size: 100 }, { path: '/a2', size: 300 }]], ['b', [{ path: '/b1', size: 50 }]]]);
  const st = new Map([['/a1', { state: 'uploaded' }], ['/a2', { state: 'uploading' }], ['/b1', { state: 'unknown' }]]);
  assert.deepEqual(J.uploadBytes(st, files), { total: 400, uploaded: 100 });
});

test('uploadEta needs a basis and extrapolates the average rate', () => {
  assert.equal(J.uploadEta({ total: 100, uploaded: 0 }, 60000), null);
  assert.equal(J.uploadEta({ total: 100, uploaded: 50 }, 5000), null);
  assert.equal(J.uploadEta({ total: 100, uploaded: 25 }, 60000), 180000);
  assert.equal(J.uploadEta({ total: 100, uploaded: 100 }, 60000), null);
});

test('watchUploads reports bytes, eta and calls onTick', async () => {
  const store = J.createJobStore();
  store.start('backup', [{ id: 'a', name: 'a' }]);
  const at = store.current().startedAt;
  store.finish({ uploading: true });
  const files = new Map([['a', [{ path: '/a1', size: 10 }]]]);
  let ticks = 0;
  await new Promise((resolve) => J.watchUploads(store, at, files, { intervalMs: 5, read: async () => new Map([['/a1', { state: 'uploading' }]]), onTick: () => { ticks++; if (ticks === 2) resolve(); } }));
  const u = store.current().upload;
  assert.equal(u.bytesTotal, 10);
  assert.equal(u.bytesUploaded, 0);
  assert.ok(ticks >= 2);
});

test('upload sidecar: written, merged with the previous one, read back', async () => {
  const dir = tmp();
  const files = new Map([['p1', [{ path: '/x' }]], ['p2', [{ path: '/y' }]]]);
  await CB.writeUploadState(dir, new Map([['/x', { state: 'uploaded' }], ['/y', { state: 'uploading' }]]), files, { total: 2, uploaded: 1 });
  let s = await CB.readUploadState(dir);
  assert.equal(s.complete, false);
  assert.equal(CB.sourceUploadState(s, 'p1'), 'ok');
  assert.equal(CB.sourceUploadState(s, 'p2'), 'not-uploaded');
  assert.equal(CB.sourceUploadState(s, 'unknown-id'), 'ok');
  await CB.writeUploadState(dir, new Map([['/y', { state: 'uploaded' }]]), new Map([['p2', [{ path: '/y' }]]]), { total: 2, uploaded: 2 });
  s = await CB.readUploadState(dir);
  assert.equal(s.complete, true);
  assert.deepEqual(s.items, { p1: true, p2: true });
  assert.equal(await CB.readUploadState(tmp()), null);
  assert.equal(CB.sourceUploadState(null, 'p1'), 'ok');
});

test('icloudProbe: off only when missing, not a directory or plainly unwritable', () => {
  const d = tmp();
  assert.equal(CB.icloudProbe(d), 'ok');
  assert.equal(CB.icloudProbe(path.join(d, 'missing')), 'off');
  const f = path.join(d, 'file'); fs.writeFileSync(f, 'x');
  assert.equal(CB.icloudProbe(f), 'off');
  const ro = path.join(d, 'ro'); fs.mkdirSync(ro); fs.chmodSync(ro, 0o500);
  if (process.getuid && process.getuid() !== 0) assert.equal(CB.icloudProbe(ro), 'off');
  fs.chmodSync(ro, 0o700);
});

test('resolveBackupRoot reports icloud-off only when the iCloud Drive folder is missing', () => {
  const home = tmp();
  assert.throws(() => CB.resolveBackupRoot({ home, create: false }), (e) => e.code === 'icloud-off');
  fs.mkdirSync(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), { recursive: true });
  assert.equal(CB.resolveBackupRoot({ home, create: false }).kind, 'icloud');
});

test('listBackups carries size and the source upload state per project', async () => {
  const home = tmp();
  const dir = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent Office', 'backups', 'm1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'backup.json'), JSON.stringify({ format: CB.FORMAT, at: 5, projects: [{ id: 'p1', name: 'One', hasFiles: true, complete: true, fsize: 1000, ssize: 5 }, { id: 'p2', name: 'Two', hasFiles: true, complete: true }] }));
  await CB.writeUploadState(dir, new Map([['/x', { state: 'uploaded' }], ['/y', { state: 'waiting' }]]), new Map([['p1', [{ path: '/x' }]], ['p2', [{ path: '/y' }]]]), { total: 2, uploaded: 1 });
  const exec = async () => ({ stdout: '' });
  const [b] = await CB.listBackups({ home, exec });
  assert.equal(b.upload.complete, false);
  assert.equal(b.projects[0].size, 1005);
  assert.equal(b.projects[0].source, 'ok');
  assert.equal(b.projects[1].source, 'not-uploaded');
});
