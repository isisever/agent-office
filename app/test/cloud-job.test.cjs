const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const J = require('../src/cloud-job.js');
const CB = require('../src/cloud-backup.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cj-'));
const w = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const exec = (c, a, o) => (c === 'brctl' ? Promise.resolve({ stdout: '' }) : new Promise((res, rej) => require('child_process').execFile(c, a, { ...o, maxBuffer: 1 << 24 }, (e, stdout, stderr) => (e ? rej(Object.assign(new Error(String(stderr || e.message)), { code: e.code })) : res({ stdout })))));

test('job store: transitions, totals and single flight', () => {
  const events = [];
  const s = J.createJobStore({ emit: (j) => events.push(j), now: () => 1000 });
  assert.equal(s.current(), null);
  const a = s.start('backup', [{ id: 'a', name: 'A', bytes: 100 }, { id: 'b', name: 'B', bytes: 300 }]);
  assert.equal(a.started, true);
  assert.equal(s.busy(), true);
  assert.equal(s.start('restore', [{ id: 'x', name: 'X' }]).started, false);   // the running job is returned, not replaced
  assert.equal(s.start('restore', []).job.kind, 'backup');
  s.update('a', { status: 'packing' });
  s.update('a', { status: 'skipped-unchanged' });
  s.update('b', { status: 'uploading', uploadedPct: 50 });
  let j = s.current();
  assert.deepEqual([j.done, j.total, j.bytesTotal, j.bytesDone], [2, 2, 400, 250]);
  s.finish({ uploading: true });
  assert.equal(s.busy(), false);
  assert.equal(s.current().phase, 'uploading');
  s.update('b', { status: 'uploaded', uploadedPct: 100 });
  assert.equal(s.current().bytesDone, 400);
  s.settle();
  assert.equal(s.current().phase, 'finished');
  assert.ok(events.length >= 6);
  assert.equal(s.start('restore', [{ id: 'x', name: 'X' }]).started, true);   // free again after the run
  s.update('x', { status: 'failed', error: 'boom' });
  assert.equal(s.current().items[0].error, 'boom');
  s.update('x', { status: 'restored' });
  assert.equal(s.current().items[0].error, undefined);
});

test('upload status parser reads sample osascript output', () => {
  const out = JSON.stringify([
    { path: '/i/a.tar.gz', ubiq: true, uploaded: true, uploading: false, error: null },
    { path: '/i/b.tar.gz', ubiq: true, uploaded: false, uploading: true, error: null },
    { path: '/i/c.tar.gz', ubiq: true, uploaded: false, uploading: false, error: null },
    { path: '/i/d.tar.gz', ubiq: true, uploaded: false, uploading: false, error: 'Couldn’t access your iCloud account.' },
    { path: '/etc/hosts', ubiq: null, uploaded: null, uploading: null, error: null },
    { path: '/gone', error: 'unreadable' },
  ]);
  const m = J.parseUploadStatus(`${out}\n`);
  assert.equal(m.get('/i/a.tar.gz').state, 'uploaded');
  assert.equal(m.get('/i/b.tar.gz').state, 'uploading');
  assert.equal(m.get('/i/c.tar.gz').state, 'waiting');
  assert.equal(m.get('/i/d.tar.gz').state, 'error');
  assert.match(m.get('/i/d.tar.gz').error, /iCloud/);
  assert.equal(m.get('/etc/hosts').state, 'unknown');
  assert.equal(m.get('/gone').state, 'unknown');
  assert.equal(J.parseUploadStatus('garbage').size, 0);
  assert.match(J.uploadScript(['/a b/c']), /"\/a b\/c"/);
});

test('upload watcher reports file counts on the job, marks items uploaded, and stops', async () => {
  const s = J.createJobStore();
  s.start('backup', [{ id: 'p', name: 'P', bytes: 300 }]);
  s.update('p', { status: 'backed-up' });
  s.finish({ uploading: true });
  const at = s.current().startedAt;
  assert.equal(s.current().done, 1);   // done as soon as the archive is written locally
  const files = new Map([['p', [{ path: '/f1', size: 100 }, { path: '/f2', size: 200 }]]]);
  const rounds = [
    new Map([['/f1', { state: 'uploaded' }], ['/f2', { state: 'uploading' }]]),
    new Map([['/f1', { state: 'uploaded' }], ['/f2', { state: 'uploaded' }]]),
  ];
  const seen = [];
  await new Promise((resolve) => J.watchUploads(s, at, files, { intervalMs: 5, read: async () => { const r = rounds.shift(); seen.push(s.current().items[0].status); return r; }, onDone: resolve }));
  assert.deepEqual(seen, ['backed-up', 'backed-up']);   // a partial upload never changes the item
  assert.equal(s.current().items[0].status, 'uploaded');
  assert.equal(s.current().phase, 'finished');
  assert.equal(s.current().upload.total, 2);
  assert.equal(s.current().upload.uploaded, 2);
  assert.equal(s.current().upload.stalledMs, 0);
});

test('upload watcher: a partial upload is reported as counts and a stall is job-level only', async () => {
  const s = J.createJobStore();
  s.start('backup', [{ id: 'p', name: 'P', bytes: 300 }]);
  s.update('p', { status: 'backed-up' });
  s.finish({ uploading: true });
  const at = s.current().startedAt;
  const files = new Map([['p', [{ path: '/f1', size: 100 }, { path: '/f2', size: 200 }]]]);
  const same = new Map([['/f1', { state: 'uploaded' }], ['/f2', { state: 'uploading' }]]);
  let n = 0;
  let stop = () => {};
  await new Promise((resolve) => { stop = J.watchUploads(s, at, files, { intervalMs: 5, read: async () => { if (++n === 3) setTimeout(resolve, 0); return same; } }); });
  stop();
  const j = s.current();
  assert.deepEqual([j.upload.total, j.upload.uploaded], [2, 1]);
  assert.equal(j.items[0].status, 'backed-up');
  assert.equal(j.items[0].stalledMs, undefined);
});

test('backup records real sizes, skips unchanged with previous size, and restore is single flight', async () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), { recursive: true });
  const proj = path.join(tmp(), 'proj');
  w(path.join(proj, 'a.txt'), 'x'.repeat(5000));
  const state = { projects: [{ id: 'p1', name: 'Proj', dir: proj }], accounts: [] };
  const events = [];
  CB.onJob((j) => events.push(j));
  const r1 = await CB.backupNow({ home, state, exec, machine: 'm1', readUpload: async () => new Map(), uploadPollMs: 5 });
  assert.equal(r1.projects, 1);
  let job = CB.currentJob();
  assert.equal(job.kind, 'backup');
  assert.equal(job.items[0].status, 'backed-up');   // finished locally; iCloud's upload is not part of the item
  assert.equal(job.done, 1);
  assert.equal(job.running, false);
  assert.ok(job.items[0].bytes > 0 && job.bytesTotal === job.items[0].bytes);
  const first = job.items[0].bytes;
  const doc = JSON.parse(fs.readFileSync(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent Office', 'backups', 'm1', 'backup.json'), 'utf8'));
  assert.equal(doc.projects[0].fsize, first);
  await new Promise((r) => setTimeout(r, 30));
  const r2 = await CB.backupNow({ home, state, exec, machine: 'm1' });
  assert.equal(r2.written.size, 0);
  job = CB.currentJob();
  assert.equal(job.items[0].status, 'skipped-unchanged');
  assert.equal(job.items[0].bytes, first);   // the size comes from the previous backup.json
  assert.equal(job.bytesDone, first);
  assert.ok(events.some((e) => e.items.some((i) => i.status === 'packing')));
  // restore: a second call while the first runs is refused with busy and the running job stays
  const p1 = CB.restore({ backgroundMs: 0, home, machine: 'm1', ids: ['p1'], baseDir: path.join(tmp(), 'out'), exec, timeoutMs: 50 });
  await assert.rejects(CB.restore({ backgroundMs: 0, home, machine: 'm1', ids: ['p1'], baseDir: path.join(tmp(), 'out2'), exec, timeoutMs: 50 }), (e) => e.code === 'busy');
  assert.equal(CB.currentJob().kind, 'restore');
  const res = await p1;
  assert.equal(res.results[0].status, 'copied');
  job = CB.currentJob();
  assert.equal(job.running, false);
  assert.equal(job.items[0].status, 'restored');
  assert.ok(job.items[0].bytes > 0);
  CB.onJob(null);
});

test('backup claims the job before its first await: a restore in the gap is rejected and leaves the job alone', async () => {
  const home = tmp();
  const state = { projects: [], accounts: [] };
  const run = CB.backupNow({ home, state, exec, machine: 'race' }).catch((e) => e);   // no iCloud folder: fails after the claim
  assert.equal(CB.currentJob().kind, 'backup');   // claimed synchronously
  const rejected = assert.rejects(CB.restore({ backgroundMs: 0, home, machine: 'race', ids: [], baseDir: tmp(), exec, timeoutMs: 50 }), (e) => e.code === 'busy');   // starts inside the backup's pre-await gap
  assert.equal(CB.currentJob().kind, 'backup');
  assert.equal(CB.currentJob().running, true);   // the rejected restore did not touch the backup's job
  await rejected;
  await run;
  assert.equal(CB.currentJob().running, false);
  CB.onJob(null);
});

test('job totals: failed items leave bytesTotal; unknown upload status is not "uploaded"', async () => {
  const s = J.createJobStore();
  s.start('backup', [{ id: 'a', name: 'A', bytes: 100 }, { id: 'b', name: 'B', bytes: 50 }]);
  s.update('a', { status: 'uploaded', uploadedPct: 100 });
  s.update('b', { status: 'failed', error: 'x' });
  s.finish({ uploading: true });
  assert.equal(s.current().bytesTotal, 100);
  assert.equal(s.current().bytesTotal - s.current().bytesDone, 0);
  const s2 = J.createJobStore();
  s2.start('backup', [{ id: 'a', name: 'A', bytes: 10 }]);
  s2.update('a', { status: 'uploading' });
  s2.finish({ uploading: true });
  const at = s2.current().startedAt;
  await new Promise((res) => { J.watchUploads(s2, at, new Map([['a', [{ path: '/x', size: 10 }]]]), { intervalMs: 5, read: async () => new Map([['/x', { state: 'unknown' }]]), onDone: res }); });
  assert.equal(s2.current().items[0].status, 'uploading');
  assert.notEqual(s2.current().items[0].uploadedPct, 100);
});

test('restored accounts reach "restored" so done reaches total', async () => {
  const home = tmp();
  const root = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent Office', 'backups', 'm9');
  w(path.join(root, 'backup.json'), JSON.stringify({ format: CB.FORMAT, machine: 'm9', at: 1, settings: {}, accounts: [{ id: 'acc1', label: 'Acc', configDir: '/x', hasConfig: true, size: 10 }], projects: [] }));
  const src = path.join(tmp(), 'cfg');
  w(path.join(src, 'settings.json'), '{}');
  fs.mkdirSync(path.join(root, 'accounts'), { recursive: true });
  require('child_process').execFileSync('/usr/bin/tar', ['-czf', path.join(root, 'accounts', 'acc1.tar.gz'), '-C', src, '.']);
  const accountsDir = path.join(tmp(), 'accts');
  const r = await CB.restore({ backgroundMs: 0, home, machine: 'm9', ids: [], baseDir: tmp(), exec, accountsDir, timeoutMs: 50 });
  assert.equal(r.accounts.length, 1);
  const job = CB.currentJob();
  assert.equal(job.items.find((i) => i.id === 'account:acc1').status, 'restored');
  assert.equal(job.done, job.total);
  CB.onJob(null);
});

test('a vanished sessions folder clears the stored sessions size', async () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), { recursive: true });
  const proj = path.join(tmp(), 'proj');
  w(path.join(proj, 'a.txt'), 'hello');
  const sess = path.join(home, '.claude', 'projects', CB.encodePath(proj));
  w(path.join(sess, 's1.jsonl'), '{}\n');
  const state = { projects: [{ id: 'p1', name: 'Proj', dir: proj }], accounts: [] };
  const docPath = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent Office', 'backups', 'm5', 'backup.json');
  await CB.backupNow({ home, state, exec, machine: 'm5', readUpload: async () => new Map(), uploadPollMs: 5 });
  assert.ok(JSON.parse(fs.readFileSync(docPath, 'utf8')).projects[0].ssize > 0);
  fs.rmSync(sess, { recursive: true });
  w(path.join(proj, 'b.txt'), 'changed');   // force a new project archive
  await CB.backupNow({ home, state, exec, machine: 'm5', readUpload: async () => new Map(), uploadPollMs: 5 });
  assert.equal(JSON.parse(fs.readFileSync(docPath, 'utf8')).projects[0].ssize, undefined);
  CB.stopUploadWatch();
  CB.onJob(null);
});

test('upload watch giving up ends the upload: counts stay, ended is set and the job settles', async () => {
  const s = J.createJobStore();
  s.start('backup', [{ id: 'p', name: 'P', bytes: 300 }]);
  s.update('p', { status: 'backed-up' });
  s.finish({ uploading: true });
  const at = s.current().startedAt;
  const files = new Map([['p', [{ path: '/f1', size: 100 }, { path: '/f2', size: 200 }]]]);
  const rounds = [new Map([['/f1', { state: 'uploaded' }], ['/f2', { state: 'uploading' }]]), new Map()];
  await new Promise((resolve) => J.watchUploads(s, at, files, { intervalMs: 5, read: async () => rounds.shift() || new Map(), onDone: resolve }));
  const u = s.current().upload;
  assert.equal(u.ended, true); assert.equal(u.uploaded, 1); assert.equal(u.total, 2); assert.equal(u.stalledMs, 0);
  assert.equal(s.current().phase, 'finished');
});
