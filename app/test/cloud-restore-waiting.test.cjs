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
  const r = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2', 'p3'], baseDir: tmp(), exec, timeoutMs: 100 });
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
  const first = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2'], baseDir, exec, timeoutMs: 100 });
  assert.equal(first.summary.restored, 1);
  const marker = path.join(baseDir, 'Proj0', 'marker.txt');
  fs.writeFileSync(marker, 'local edit');
  f.arrive('p1'); f.arrive('p2');
  const second = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2'], baseDir, exec, existingDirs: first.projects.map((p) => p.dir), timeoutMs: 100 });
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
  const r = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0', 'p1', 'p2'], baseDir: tmp(), exec: stuck, timeoutMs: 600 });
  assert.ok(Date.now() - t0 < 4000, 'three items wait on one deadline, not three');
  assert.ok(r.results.every((x) => x.status === 'waiting-icloud'));
  assert.ok(starts.length >= 3);
});
