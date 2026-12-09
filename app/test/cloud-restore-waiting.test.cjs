const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const J = require('../src/cloud-job.js');
const CB = require('../src/cloud-backup.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crw-'));
const machineDir = (home) => path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent Office', 'backups', 'm1');
const realExec = (c, a, o) => new Promise((res, rej) => execFile(c, a, { ...o, maxBuffer: 1 << 24 }, (e, stdout, stderr) => (e ? rej(Object.assign(new Error(String(stderr || e.message)), { code: e.code })) : res({ stdout }))));
const exec = (c, a, o) => (c === 'brctl' ? Promise.resolve({ stdout: '' }) : realExec(c, a, o));

/** A synced backup on "machine B": a manifest of `n` projects whose archives exist only for the ids in `have`. */
function fixture(n, have) {
  const home = tmp();
  const dir = machineDir(home);
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const projects = [];
  const makeArchive = (id) => {
    const src = tmp();
    fs.writeFileSync(path.join(src, 'readme.txt'), `project ${id}`);
    const file = path.join(dir, 'files', `${id}.tar.gz`);
    execFileSync('/usr/bin/tar', ['-czf', file, '-C', src, '.']);
    return fs.statSync(file).size;
  };
  const sizes = {};
  for (let i = 0; i < n; i++) {
    const id = `p${i}`;
    sizes[id] = makeArchive(id);
    projects.push({ id, name: `Proj${i}`, folderName: `Proj${i}`, dir: `/old/Proj${i}`, hasFiles: true, complete: true, fsize: sizes[id] });
    if (!have.includes(id)) fs.renameSync(path.join(dir, 'files', `${id}.tar.gz`), path.join(dir, `${id}.hidden`));   // not synced yet
  }
  fs.writeFileSync(path.join(dir, 'backup.json'), JSON.stringify({ format: CB.FORMAT, machine: 'm1', at: 1, settings: {}, accounts: [], projects }));
  const arrive = (id) => fs.renameSync(path.join(dir, `${id}.hidden`), path.join(dir, 'files', `${id}.tar.gz`));
  return { home, dir, arrive };
}

test('a failed item is not counted as backed up', () => {
  const store = J.createJobStore();
  store.start('backup', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  store.update('a', { status: 'uploaded' });
  store.update('b', { status: 'skipped-unchanged' });
  store.update('c', { status: 'failed', error: 'folder missing' });
  store.finish();
  const job = store.current();
  assert.equal(job.total, 3);
  assert.equal(job.done, 2);
  assert.equal(job.failed, 1);
  assert.ok(!J.ITEM_DONE.has('failed'));
  assert.equal(job.items.find((i) => i.id === 'c').error, 'folder missing');
});

test('a dataless iCloud file triggers a download and is waited for', async () => {
  const dir = tmp();
  const file = path.join(dir, 'backup.json');
  fs.writeFileSync(file, '{}');
  if (process.platform !== 'darwin') return;   // dataless detection is macOS only
  let dataless = true;
  const calls = [];
  const fake = async (c, a) => {
    calls.push([c, ...a]);
    if (c === 'brctl') { dataless = false; return { stdout: '' }; }   // the download materialises the file
    return { stdout: dataless ? '-rw-r--r--  1 u  staff  dataless  2 Jan 1 00:00 backup.json\n' : '-rw-r--r--  1 u  staff  -  2 Jan 1 00:00 backup.json\n' };
  };
  await CB.ensureDownloaded(file, { exec: fake, timeoutMs: 2000 });
  assert.deepEqual(calls.find((x) => x[0] === 'brctl'), ['brctl', 'download', file]);
  // never arrives: a not-downloaded error, which restore reports as waiting instead of failing the job
  const stuck = async (c) => (c === 'brctl' ? { stdout: '' } : { stdout: '-rw-r--r--  1 u  staff  dataless  2 Jan 1 00:00 backup.json\n' });
  await assert.rejects(() => CB.ensureDownloaded(file, { exec: stuck, timeoutMs: 100 }), (e) => e.code === 'not-downloaded');
});

test('a partly synced manifest reports the missing items as waiting for iCloud', async () => {
  const f = fixture(4, ['p0']);
  const r = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2', 'p3'], baseDir: tmp(), exec, timeoutMs: 100, backgroundMs: 0 });
  const by = Object.fromEntries(r.results.map((x) => [x.id, x.status]));
  assert.equal(by.p0, 'copied');
  assert.deepEqual([by.p1, by.p2, by.p3], ['waiting-icloud', 'waiting-icloud', 'waiting-icloud']);
  assert.deepEqual(r.summary, { expected: 4, restored: 1, exists: 0, waiting: 3, failed: 0, manual: 0 });
  assert.equal(r.projects.length, 1);
  const job = CB.currentJob();
  assert.equal(job.waiting, 3);
  assert.equal(job.failed, 0);
});

test('a retry restores only the missing projects and never touches restored ones', async () => {
  const f = fixture(3, ['p0']);
  const baseDir = tmp();
  const first = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2'], baseDir, exec, timeoutMs: 100, backgroundMs: 0 });
  assert.equal(first.summary.restored, 1);
  const marker = path.join(baseDir, 'Proj0', 'marker.txt');
  fs.writeFileSync(marker, 'local edit');
  f.arrive('p1'); f.arrive('p2');
  const second = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2'], baseDir, exec, existingDirs: first.projects.map((p) => p.dir), timeoutMs: 100, backgroundMs: 0 });
  const by = Object.fromEntries(second.results.map((x) => [x.id, x.status]));
  assert.deepEqual(by, { p0: 'exists', p1: 'copied', p2: 'copied' });
  assert.equal(second.projects.length, 2);
  assert.equal(second.summary.waiting, 0);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'local edit');
});

test('dataless parsing reads the flags column only and fails safe', async () => {
  const dir = tmp();
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'x');
  if (process.platform !== 'darwin') return;
  const line = (flags, name) => `-rw-r--r--  1 u  staff  ${flags}  2 Jan  1 00:00 ${name}\n`;
  assert.equal(await CB.hasDataless(file, async () => ({ stdout: line('-', 'dataless.txt') })), false);   // a name is not a flag
  assert.equal(await CB.hasDataless(file, async () => ({ stdout: line('compressed,dataless', 'a.txt') })), true);
  assert.equal(await CB.hasDataless(file, async () => { throw new Error('ls failed'); }), true);   // unknown = pending
});

test('downloads start together and share one deadline', async () => {
  const f = fixture(3, ['p0', 'p1', 'p2']);
  const starts = [];
  const t0 = Date.now();
  const spy = async (c, a, o) => { if (c === 'brctl') starts.push(a[1]); return exec(c, a, o); };
  const stuck = async (c, a, o) => (c === '/bin/ls' && String(a[a.length - 1]).endsWith('.tar.gz') ? { stdout: '-rw-r--r--  1 u  staff  dataless  2 Jan  1 00:00 x\n' } : spy(c, a, o));
  if (process.platform !== 'darwin') return;
  const r = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2'], baseDir: tmp(), exec: stuck, timeoutMs: 600, backgroundMs: 0 });
  assert.ok(Date.now() - t0 < 4000, 'three items wait on one deadline, not three');
  assert.ok(r.results.every((x) => x.status === 'waiting-icloud'));
  assert.ok(starts.length >= 3);
});

test('items still downloading keep being polled and are restored as they arrive', async () => {
  const f = fixture(3, ['p0']);
  const batches = [];
  setTimeout(() => f.arrive('p1'), 150);
  setTimeout(() => f.arrive('p2'), 400);
  const first = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2'], baseDir: tmp(), exec, timeoutMs: 100, itemWaitMs: 20, pollMs: 50, backgroundMs: 5000, onBatch: (b) => batches.push(b.projects.length) });
  const r = await first.watchDone;
  assert.deepEqual(Object.fromEntries(r.results.map((x) => [x.id, x.status])), { p0: 'copied', p1: 'copied', p2: 'copied' });
  assert.equal(r.projects.length, 3);
  assert.equal(r.summary.waiting, 0);
  assert.equal(batches[0], 1, 'the ready item was reported at once');
  assert.equal(batches.reduce((a, b) => a + b, 0), 3);
});

test('cancel stops the background wait and does not leak into the next restore', async () => {
  const f = fixture(2, ['p0']);
  const run = CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1'], baseDir: tmp(), exec, timeoutMs: 100, itemWaitMs: 20, pollMs: 50, backgroundMs: 60000 });
  setTimeout(() => CB.cancelWait(), 200);
  const r = await (await run).watchDone;
  assert.equal(r.summary.waiting, 1);
  if (process.platform !== 'darwin') return;
  // a later wait (not part of a restore) still polls until its deadline
  const file = path.join(f.dir, 'backup.json');
  let calls = 0;
  const slow = async (c) => (c === 'brctl' ? { stdout: '' } : (calls++, { stdout: calls < 4 ? '-rw-r--r--  1 u  staff  dataless  2 Jan 1 00:00 backup.json\n' : '-rw-r--r--  1 u  staff  -  2 Jan 1 00:00 backup.json\n' }));
  await CB.ensureDownloaded(file, { exec: slow, timeoutMs: 2000 });
});

test('writeUploadState is async, never throws and coalesces overlapping writes', async () => {
  const dir = tmp();
  const mk = (n) => [new Map([['/x', { state: n > 1 ? 'uploaded' : 'uploading' }]]), new Map([['p1', [{ path: '/x' }]]]), { total: 1, uploaded: n > 1 ? 1 : 0 }];
  const ps = [CB.writeUploadState(dir, ...mk(1)), CB.writeUploadState(dir, ...mk(2)), CB.writeUploadState(dir, ...mk(2))];
  await Promise.all(ps);
  assert.equal((await CB.readUploadState(dir)).items.p1, true);
  await CB.writeUploadState(path.join(dir, 'nope', '\0bad'), ...mk(1));   // an unwritable target is swallowed
});

const opts = (f, extra) => ({ home: f.home, machine: 'm1', baseDir: tmp(), exec, timeoutMs: 100, itemWaitMs: 20, pollMs: 50, ...extra });

test('the job slot is freed while items still wait, and the watcher restores a later-downloaded item', async () => {
  const f = fixture(2, ['p0']);
  const done = [];
  const first = await CB.restore(opts(f, { ids: ['p0', 'p1'], backgroundMs: 5000, onDone: (r) => done.push(r) }));
  assert.equal(CB.currentJob().running, false, 'the restore job no longer holds the slot');
  assert.equal(first.summary.waiting, 1);
  assert.equal(done.length, 0);
  f.arrive('p1');
  const end = await first.watchDone;
  assert.equal(end.results.find((x) => x.id === 'p1').status, 'copied');
  assert.equal(done.length, 1, 'a final notice fires when the watcher ends');
  assert.equal(end.summary.waiting, 0);
  assert.equal(CB.currentJob().running, false);
});

test('items whose source has not uploaded are not polled', async () => {
  const f = fixture(2, ['p0']);
  fs.writeFileSync(path.join(f.dir, 'upload-state.json'), JSON.stringify({ items: { p1: false } }));
  let passes = 0;
  const first = await CB.restore(opts(f, { ids: ['p0', 'p1'], backgroundMs: 2000, getPendingSessions: () => { passes++; return []; } }));
  const end = await first.watchDone;
  assert.equal(passes, 0, 'no watcher pass for an item that was never uploaded');
  assert.deepEqual(end.notUploaded, ['p1']);
  assert.equal(end.results.find((x) => x.id === 'p1').detail, 'not-uploaded-source');
});

test('a failed poll is logged and polling goes on; the last error surfaces when items stay unrestored', async () => {
  const f = fixture(2, ['p0']);
  let n = 0;
  const log = console.error; console.error = () => {};
  try {
    const first = await CB.restore(opts(f, { ids: ['p0', 'p1'], backgroundMs: 5000, getPendingSessions: () => { if (n++ === 0) throw new Error('boom'); return []; } }));
    setTimeout(() => f.arrive('p1'), 150);
    const end = await first.watchDone;
    assert.equal(end.results.find((x) => x.id === 'p1').status, 'copied', 'one failed pass did not end the watch');
    assert.equal(end.error, undefined);
    const g = fixture(2, ['p0']);
    const second = await CB.restore(opts(g, { ids: ['p0', 'p1'], backgroundMs: 300, getPendingSessions: () => { throw new Error('still broken'); } }));
    const end2 = await second.watchDone;
    assert.equal(end2.error, 'still broken');
    assert.equal(end2.summary.waiting, 1);
  } finally { console.error = log; }
});

test('the pending watch is reported for persistence and can be resumed', async () => {
  const f = fixture(2, ['p0']);
  const infos = [];
  const first = await CB.restore(opts(f, { ids: ['p0', 'p1'], backgroundMs: 200, onWatch: (w) => infos.push(w) }));
  assert.deepEqual(infos[0].ids, ['p1']);
  assert.equal(infos[0].machine, 'm1');
  assert.ok(infos[0].deadline > Date.now() - 1000);
  await first.watchDone;   // deadline passes with the item still missing
  // "next launch": resume with the persisted ids once the archive has arrived
  f.arrive('p1');
  const end = await CB.resumeWatch({ ...opts(f, {}), ids: infos[0].ids, backgroundMs: 3000 });
  assert.equal(end.results.find((x) => x.id === 'p1').status, 'copied');
  assert.equal(CB.watchInfo(), null);
});

test('every watcher pass reads the live pending-session list', async () => {
  const f = fixture(2, ['p0']);
  let reads = 0;
  const first = await CB.restore(opts(f, { ids: ['p0', 'p1'], backgroundMs: 400, getPendingSessions: () => { reads++; return []; } }));
  await first.watchDone;
  assert.ok(reads >= 2, `the list was re-read on later passes (${reads})`);
});
