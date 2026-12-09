const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const CB = require('../src/cloud-backup.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cb-'));
const cloud = (home) => fs.mkdirSync(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), { recursive: true });
const dest = (home) => path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent Office', 'backups', 'm1');
const w = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const git = (d, ...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8' }).trim();
const noBrctl = async (c, a, o) => (c === 'brctl' ? { stdout: '' } : require('child_process').execFileSync(c, a, { ...o, encoding: 'utf8' }) && { stdout: '' });
// Real exec for rsync/git; brctl is a no-op.
const exec = (c, a, o) => new Promise((res, rej) => (c === 'brctl' ? res({ stdout: '' }) : require('child_process').execFile(c, a, { ...o, maxBuffer: 1 << 24 }, (e, so, se) => (e ? rej(Object.assign(new Error(se || e.message), { code: e.code, signal: e.signal })) : res({ stdout: String(so) })))));
void noBrctl;

/** Extracts one stored archive of a backup into a fresh temp dir and returns that dir. */
function unpack(home, kind, id) {
  const out = tmp();
  execFileSync('/usr/bin/tar', ['-xzf', path.join(dest(home), kind, `${id}.tar.gz`), '-C', out]);
  return out;
}

function setup() {
  const home = tmp(); cloud(home);
  const proj = path.join(tmp(), 'Alpha');
  fs.mkdirSync(proj);
  git(proj, 'init', '-q', '-b', 'main');
  git(proj, 'config', 'user.email', 'a@b.c'); git(proj, 'config', 'user.name', 'a');
  w(path.join(proj, 'a.txt'), 'one'); git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'one');
  git(proj, 'branch', 'build');   // unpacked ref .git/refs/heads/build
  w(path.join(proj, '.env'), 'SECRET=1'); w(path.join(proj, 'wip.txt'), 'uncommitted');
  w(path.join(proj, 'node_modules', 'x.js'), 'x'); w(path.join(proj, 'build', 'o.js'), 'o');
  w(path.join(proj, 'src', 'build', 'keep-not.js'), 'o');
  fs.symlinkSync('a.txt', path.join(proj, 'link'));
  const cfg = path.join(tmp(), 'acct');
  w(path.join(cfg, 'settings.json'), '{}'); w(path.join(cfg, '.credentials.json'), 'TOKEN'); w(path.join(cfg, 'my-token.txt'), 't');
  const enc = CB.encodePath(proj);
  w(path.join(cfg, 'projects', enc, 's1.jsonl'), JSON.stringify({ cwd: proj, type: 'x' }) + '\n');
  w(path.join(cfg, 'projects', enc, 'memory', 'm.md'), 'mem');
  const state = { theme: 'dark', accounts: [{ id: 'acc2', label: 'Work', configDir: cfg }], projects: [{ id: 'p1', dir: proj, name: 'Alpha', accountId: 'acc2', apiKey: 'zzz', env: { A: '1' }, mcp: { s: 1 } }] };
  return { home, proj, cfg, state };
}

test('backup copies full project incl. .git, .env, unpacked build ref; excludes only dependency dirs', async () => {
  const s = setup();
  const prog = [];
  const r = await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1', onProgress: (e) => prog.push(e) });
  assert.equal(r.projects, 1); assert.deepEqual(r.problems, []);
  assert.deepEqual(prog.map((e) => [e.i, e.n, e.name]), [[1, 1, 'Alpha']]);
  assert.ok(fs.statSync(path.join(dest(s.home), 'files', 'p1.tar.gz')).isFile() && !fs.existsSync(path.join(dest(s.home), 'files', 'p1')), 'one archive, no per-file mirror');
  const f = unpack(s.home, 'files', 'p1');
  assert.ok(fs.existsSync(path.join(f, '.env')) && fs.existsSync(path.join(f, 'wip.txt')));
  assert.ok(fs.existsSync(path.join(f, '.git', 'objects')));
  assert.ok(fs.existsSync(path.join(f, '.git', 'refs', 'heads', 'build')), 'branch named build survives');
  assert.ok(!fs.existsSync(path.join(f, 'node_modules')) && !fs.existsSync(path.join(f, 'build')) && !fs.existsSync(path.join(f, 'src', 'build')));
  assert.equal(fs.readlinkSync(path.join(f, 'link')), 'a.txt');
  const doc = JSON.parse(fs.readFileSync(path.join(dest(s.home), 'backup.json'), 'utf8'));
  assert.equal(doc.projects[0].complete, true); assert.equal(doc.projects[0].accountId, 'acc2');
});

test('transcripts and memory come from the account config dir; token files are not backed up', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const d = dest(s.home);
  const sess = unpack(s.home, 'sessions', 'p1'), acc = unpack(s.home, 'accounts', 'acc2');
  assert.ok(fs.existsSync(path.join(sess, 's1.jsonl')) && fs.existsSync(path.join(sess, 'memory', 'm.md')));
  assert.ok(fs.existsSync(path.join(acc, 'settings.json')));
  assert.ok(!fs.existsSync(path.join(acc, '.credentials.json')) && !fs.existsSync(path.join(acc, 'my-token.txt')));
  assert.ok(!fs.existsSync(path.join(acc, 'projects')));
  void d;
});

test('restore: identical git repo, account kept without logins, sessions re-encoded with cwd rewritten', async () => {
  const s = setup();
  git(s.proj, 'stash', 'list');
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const base = tmp(); const accountsDir = tmp();
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir, existingAccounts: [] });
  const t = path.join(base, 'Alpha');
  assert.equal(r.results[0].status, 'copied');
  assert.equal(git(t, 'rev-parse', 'HEAD'), git(s.proj, 'rev-parse', 'HEAD'));
  assert.match(git(t, 'status', '--porcelain'), /wip\.txt/); assert.ok(git(t, 'log', '--oneline').includes('one'));
  assert.ok(git(t, 'branch').includes('build'));
  assert.ok(fs.existsSync(path.join(t, '.env')));
  assert.equal(r.projects[0].accountId, 'acc2');
  assert.equal(r.accounts[0].needsSignIn, true); assert.equal(r.accounts[0].configDir, path.join(accountsDir, 'acc2'));
  assert.ok(!fs.existsSync(path.join(accountsDir, 'acc2', '.credentials.json')));
  const moved = path.join(accountsDir, 'acc2', 'projects', CB.encodePath(t), 's1.jsonl');
  assert.equal(JSON.parse(fs.readFileSync(moved, 'utf8')).cwd, t);
});

test('restore never overwrites an existing folder', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const base = tmp(); w(path.join(base, 'Alpha', 'mine.txt'), 'm');
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
  assert.equal(r.results[0].status, 'exists'); assert.equal(r.projects.length, 0);
  assert.ok(!fs.existsSync(path.join(base, 'Alpha', 'a.txt')));
});

test('in-progress and failing projects are skipped on restore; stale tmp removed; errors recorded, run continues', async () => {
  const s = setup();
  s.state.projects.push({ id: 'p2', dir: path.join(tmp(), 'gone'), name: 'Gone' });
  w(path.join(dest(s.home), 'backup.json.123.tmp'), 'stale');
  const r = await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  assert.equal(r.problems.length, 1); assert.equal(r.problems[0].id, 'p2');
  assert.ok(!fs.existsSync(path.join(dest(s.home), 'backup.json.123.tmp')));
  const list = await CB.listBackups({ home: s.home, exec });
  assert.deepEqual(list[0].projects.map((p) => [p.id, p.complete]), [['p1', true], ['p2', false]]);
  const res = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p2'], baseDir: tmp(), exec });
  assert.equal(res.results[0].status, 'incomplete');
});

test('unparsable backup.json is listed as not downloaded yet', async () => {
  const home = tmp(); cloud(home);
  w(path.join(dest(home), 'backup.json'), '{ broken');
  const l = await CB.listBackups({ home, exec });
  assert.equal(l.length, 1); assert.equal(l[0].notDownloaded, true);
});

test('encodePath: NFC, dashes, and long paths are shortened with a hash', () => {
  assert.equal(CB.encodePath('/a/Stéfan'), CB.encodePath('/a/Stéfan'));
  assert.equal(CB.encodePath('/a/b.c'), '-a-b-c');
  const long = CB.encodePath('/' + 'x'.repeat(300));
  assert.ok(long.length < 220 && long.startsWith('-xxx'));
});

test('scrub removes real secrets only; env, mcp, auth and key settings survive', () => {
  const o = CB.scrub({ apiKey: 'a', token: 't', clientSecret: 's', password: 'p', credentials: 'c', env: { A: 1 }, mcp: { x: 1 }, auth: 'sso', key: 'k', keybinding: 'x', nested: { githubToken: 'g', ok: 1 } });
  assert.deepEqual(o, { env: { A: 1 }, mcp: { x: 1 }, auth: 'sso', key: 'k', keybinding: 'x', nested: { ok: 1 } });
});

test('resolveBackupRoot: chosen folder, then usable iCloud Drive, else icloud-off', () => {
  const home = tmp();
  assert.throws(() => CB.resolveBackupRoot({ home }), (e) => e.code === 'icloud-off');   // no silent local fallback
  cloud(home);
  const ic = CB.resolveBackupRoot({ home });
  assert.deepEqual([ic.kind, ic.icloud], ['icloud', true]);
  const chosen = path.join(tmp(), 'mine');
  const c = CB.resolveBackupRoot({ home, folder: chosen });
  assert.deepEqual([c.kind, c.icloud, c.root], ['chosen', false, chosen]);   // wins over iCloud
  const inside = CB.resolveBackupRoot({ home, folder: path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'X') });
  assert.equal(inside.icloud, true);
});

test('resolveBackupRoot: an unusable chosen folder is folder-unavailable, never a silent switch', () => {
  const home = tmp(); cloud(home);
  const file = path.join(tmp(), 'plain-file'); w(file, 'x');
  assert.throws(() => CB.resolveBackupRoot({ home, folder: file }), (e) => e.code === 'folder-unavailable');
  assert.throws(() => CB.resolveBackupRoot({ home, folder: path.join(file, 'sub') }), (e) => e.code === 'folder-unavailable');
});

test('without iCloud Drive, an explicitly chosen local folder works for backups and listing', async () => {
  const home = tmp();
  const folder = CB.localDefaultFolder(home);
  assert.deepEqual(await CB.listBackups({ home, folder, exec }), []);
  const proj = path.join(tmp(), 'proj'); w(path.join(proj, 'a.txt'), 'hello');
  const state = { projects: [{ id: 'p1', name: 'Proj', dir: proj }], accounts: [] };
  await CB.backupNow({ home, folder, state, exec, machine: 'm1' });
  assert.ok(fs.existsSync(folder));
  const l = await CB.listBackups({ home, folder, exec });
  assert.equal(l.length, 1);
  const job = CB.currentJob();
  assert.equal(job.items[0].status, 'backed-up');   // done on the local write
  assert.equal(job.running, false);
  assert.equal(job.upload, undefined);              // nothing uploads outside iCloud
  assert.notEqual(job.phase, 'uploading');
});

test('backup into an unusable chosen folder fails with folder-unavailable', async () => {
  const file = path.join(tmp(), 'f'); w(file, 'x');
  await assert.rejects(CB.backupNow({ home: tmp(), state: { projects: [], accounts: [] }, exec, machine: 'm1', folder: file }), (e) => e.code === 'folder-unavailable');
  assert.equal(CB.currentJob().running, false);
});

test('checkDiskSpace: enough, short, and unreadable', () => {
  const fake = (bavail, bsize) => () => ({ bavail, bsize });
  assert.deepEqual(CB.checkDiskSpace('/x', 1000, fake(10, 1000)), { ok: true, free: 10000, need: 1000 });
  assert.deepEqual(CB.checkDiskSpace('/x', 20000, fake(10, 1000)), { ok: false, free: 10000, need: 20000 });
  assert.deepEqual(CB.checkDiskSpace('/x', 5, () => { throw new Error('nope'); }), { ok: true, free: -1, need: 5 });
});

test('a backup that does not fit fails the item with no-space and leaves no archive', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1', statfs: () => ({ bavail: 0, bsize: 1 }) });
  const job = CB.currentJob();
  assert.ok(job.items.length > 0 && job.items.every((i) => i.status === 'failed' && /disk space/i.test(i.error)));
  assert.equal(job.done, 0);
});

const readDoc = (home) => JSON.parse(fs.readFileSync(path.join(dest(home), 'backup.json'), 'utf8'));

test('account backup never stores .claude.json* (incl. rotating backups) or the backups dir', async () => {
  const s = setup();
  w(path.join(s.cfg, '.claude.json'), 'T1'); w(path.join(s.cfg, 'backups', '.claude.json.backup.1700000000'), 'T2');
  w(path.join(s.cfg, '.claude.json.backup.5'), 'T3'); w(path.join(s.cfg, 'keep.txt'), 'k');
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const a = unpack(s.home, 'accounts', 'acc2');
  assert.ok(fs.existsSync(path.join(a, 'keep.txt')));
  assert.ok(!fs.existsSync(path.join(a, '.claude.json')) && !fs.existsSync(path.join(a, '.claude.json.backup.5')) && !fs.existsSync(path.join(a, 'backups')));
});

test('nested repo .git dirs keep build-named folders while build dirs outside .git are skipped', async () => {
  const s = setup();
  w(path.join(s.proj, 'vendor', 'inner', '.git', 'refs', 'heads', 'build', 'feat'), 'h');
  w(path.join(s.proj, 'vendor', 'inner', 'build', 'o.js'), 'o');
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const f = path.join(unpack(s.home, 'files', 'p1'), 'vendor', 'inner');
  assert.ok(fs.existsSync(path.join(f, '.git', 'refs', 'heads', 'build', 'feat')));
  assert.ok(!fs.existsSync(path.join(f, 'build')));
});

test('encodePath hashes the NFC string consistently (NFD and NFC input agree)', () => {
  const nfc = '/' + 'é'.repeat(250), nfd = nfc.normalize('NFD');
  assert.equal(CB.encodePath(nfd), CB.encodePath(nfc));
});

test('an interrupted run keeps unreached projects from the previous backup.json', async () => {
  const s = setup();
  const proj2 = path.join(tmp(), 'Beta'); w(path.join(proj2, 'b.txt'), 'b');
  s.state.projects.push({ id: 'p2', dir: proj2, name: 'Beta' });
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  // second run dies while archiving the first project
  w(path.join(s.proj, 'changed.txt'), 'c');
  const dying = (c, a, o) => (c === '/usr/bin/tar' ? Promise.reject(new Error('killed')) : exec(c, a, o));
  await CB.backupNow({ home: s.home, state: s.state, exec: dying, machine: 'm1' });
  const doc = readDoc(s.home);
  assert.deepEqual(doc.projects.map((p) => p.id).sort(), ['p1', 'p2']);
  // a run that throws before reaching p2 (hard stop) still leaves p2 listed
  let n = 0;
  const stop = (c, a, o) => { if (c === '/usr/bin/tar' && ++n === 2) throw new Error('hard stop'); return exec(c, a, o); };
  await CB.backupNow({ home: s.home, state: s.state, exec: stop, machine: 'm1' }).catch(() => {});
  assert.ok(readDoc(s.home).projects.some((p) => p.id === 'p2'));
});

test('a missing source folder keeps the previous entry and flags', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  fs.rmSync(s.proj, { recursive: true, force: true });
  const r = await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  assert.equal(r.problems.length, 1);
  const p = readDoc(s.home).projects.find((x) => x.id === 'p1');
  assert.equal(p.complete, true); assert.equal(p.hasFiles, true);
  assert.ok(fs.existsSync(path.join(unpack(s.home, 'files', 'p1'), '.env')));
});

test('restore of an incomplete project falls back to git clone', async () => {
  const s = setup();
  const bare = path.join(tmp(), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', s.proj, bare]);
  git(s.proj, 'remote', 'add', 'origin', bare);
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const doc = readDoc(s.home); doc.projects[0].complete = false;
  fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
  const base = tmp();
  const res = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
  assert.equal(res.results[0].status, 'cloned');
  assert.ok(fs.existsSync(path.join(base, 'Alpha', 'a.txt')));
});

test('concurrent backupNow calls share one in-flight run', async () => {
  const s = setup();
  let tars = 0;
  const counting = (c, a, o) => { if (c === '/usr/bin/tar') tars++; return exec(c, a, o); };
  const [a, b] = [CB.backupNow({ home: s.home, state: s.state, exec: counting, machine: 'm1' }), CB.backupNow({ home: s.home, state: s.state, exec: counting, machine: 'm1' })];
  assert.equal(a, b);
  await a;
  const once = tars;
  assert.equal(once, 3);   // project, sessions, account
  const c = CB.backupNow({ home: s.home, state: s.state, exec: counting, machine: 'm1' });   // a later call starts a fresh run
  assert.notEqual(c, a);
  await c;
  assert.equal(tars, once, 'nothing changed, so nothing is archived again');
});

test('remaining iCloud stubs throw not-downloaded; brctl gets a timeout; stub scan is async', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const d = dest(s.home);
  fs.renameSync(path.join(d, 'backup.json'), path.join(d, '.backup.json.icloud'));
  const opts = [];
  const spy = (c, a, o) => { if (c === 'brctl') opts.push(o); return exec(c, a, o); };
  await assert.rejects(() => CB.backupNow({ home: s.home, state: s.state, exec: spy, machine: 'm1', timeoutMs: 100 }), (e) => e.code === 'not-downloaded');
  assert.ok(opts.length === 1 && opts[0].timeout > 0);
  fs.renameSync(path.join(d, '.backup.json.icloud'), path.join(d, 'backup.json'));
  fs.renameSync(path.join(d, 'files', 'p1.tar.gz'), path.join(d, 'files', '.p1.tar.gz.icloud'));
  const rr = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec: spy, timeoutMs: 100 });
  assert.equal(rr.results[0].status, 'waiting-icloud');   // a stub that never arrives is waiting, not a failed job
  const l = await CB.listBackups({ home: s.home, exec: spy, timeoutMs: 100 });   // listing tolerates stubs
  assert.ok(Array.isArray(l));
});

test('an interrupted run keeps hasConfig for accounts on every save', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  assert.equal(readDoc(s.home).accounts[0].hasConfig, true);
  const seen = [];
  const dying = (c, a, o) => { if (c === '/usr/bin/tar') { seen.push(readDoc(s.home).accounts[0].hasConfig); return Promise.reject(new Error('killed')); } return exec(c, a, o); };
  w(path.join(s.proj, 'changed.txt'), 'c');
  await CB.backupNow({ home: s.home, state: s.state, exec: dying, machine: 'm1' });
  assert.ok(seen.length > 0 && seen.every((x) => x === true));
});

test('restore always creates an account config dir so the account is kept', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const doc = readDoc(s.home); doc.accounts[0].hasConfig = false;
  fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
  const accountsDir = path.join(tmp(), 'accts');
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: [], baseDir: tmp(), exec, accountsDir });
  assert.equal(r.accounts[0].configDir, path.join(accountsDir, 'acc2'));
  assert.ok(fs.statSync(r.accounts[0].configDir).isDirectory()); assert.equal(r.accounts[0].needsSignIn, true);
  assert.equal(require('../src/accounts.js').normalizeAccounts(r.accounts).length, 2);
});

test('list waits only for backup.json; restore downloads only chosen items', async () => {
  const s = setup();
  const p2 = path.join(tmp(), 'Beta'); w(path.join(p2, 'b.txt'), 'b');
  s.state.projects.push({ id: 'p2', dir: p2, name: 'Beta' });
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  fs.renameSync(path.join(dest(s.home), 'files', 'p2.tar.gz'), path.join(dest(s.home), 'files', '.p2.tar.gz.icloud'));   // belongs to the project we do not pick
  const l = await CB.listBackups({ home: s.home, exec, timeoutMs: 100 });
  assert.equal(l[0].projects.length, 2);
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec, timeoutMs: 100 });
  assert.equal(r.results[0].status, 'copied');
  // a stubbed backup.json is requested through brctl on its own
  const asked = [];
  fs.renameSync(path.join(dest(s.home), 'backup.json'), path.join(dest(s.home), '.backup.json.icloud'));
  const brctl = (c, a, o) => { if (c === 'brctl') { asked.push(a[1]); fs.renameSync(path.join(dest(s.home), '.backup.json.icloud'), path.join(dest(s.home), 'backup.json')); return Promise.resolve({ stdout: '' }); } return exec(c, a, o); };
  await CB.listBackups({ home: s.home, exec: brctl, timeoutMs: 2000 });
  assert.deepEqual(asked, [path.join(dest(s.home), 'backup.json')]);
});

test('git clone rejects option-like remote or branch and passes -- before the remote', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  for (const [remote, branch] of [['--upload-pack=touch /tmp/x', 'main'], ['/ok/repo', '--evil']]) {
    const doc = readDoc(s.home); doc.projects[0].complete = false; doc.projects[0].git = { remote, branch, dirty: false };
    fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
    const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec });
    assert.equal(r.results[0].status, 'failed');
  }
  const doc = readDoc(s.home); doc.projects[0].complete = false; doc.projects[0].git = { remote: '/ok/repo', branch: 'main', dirty: false };
  fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
  let argv = null;
  await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec: (c, a, o) => { if (c === 'git') { argv = a; return Promise.reject(new Error('no')); } return exec(c, a, o); } });
  assert.deepEqual(argv.slice(0, 4), ['clone', '--branch', 'main', '--']);
});

test('restore: one project stuck on iCloud stubs fails alone and the others are still committed', async () => {
  const s = setup();
  const p2 = path.join(tmp(), 'Beta'); w(path.join(p2, 'b.txt'), 'b');
  s.state.projects.push({ id: 'p2', dir: p2, name: 'Beta' });
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  fs.renameSync(path.join(dest(s.home), 'files', 'p2.tar.gz'), path.join(dest(s.home), 'files', '.p2.tar.gz.icloud'));
  const base = tmp();
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p2', 'p1'], baseDir: base, exec, timeoutMs: 100 });
  assert.deepEqual(r.results.map((x) => [x.id, x.status]), [['p1', 'copied'], ['p2', 'waiting-icloud']]);
  assert.equal(r.projects.length, 1);
  assert.ok(!fs.existsSync(path.join(base, 'Beta')));   // nothing half-written, so a retry works
});

test('restore: a failing account download leaves no empty config folder behind', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  fs.renameSync(path.join(dest(s.home), 'accounts', 'acc2.tar.gz'), path.join(dest(s.home), 'accounts', '.acc2.tar.gz.icloud'));
  const accountsDir = path.join(tmp(), 'accts');
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: [], baseDir: tmp(), exec, accountsDir, timeoutMs: 100 });
  assert.deepEqual(r.results.map((x) => [x.id, x.status]), [['acc2', 'failed']]); assert.match(r.results[0].error, /not downloaded/i);
  assert.deepEqual(r.accounts, []);
  assert.ok(!fs.existsSync(path.join(accountsDir, 'acc2')));
});

test('restore: a stale stub in an unused files dir does not block the git clone fallback', async () => {
  const s = setup();
  const bare = path.join(tmp(), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', s.proj, bare]);
  git(s.proj, 'remote', 'add', 'origin', bare);
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const doc = readDoc(s.home); doc.projects[0].complete = false;
  fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
  w(path.join(dest(s.home), 'files', 'p1', '.stale.icloud'), 'stub');   // an old mirror dir with a stub
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec, timeoutMs: 100 });
  assert.equal(r.results[0].status, 'cloned');
});

const tarCalls = (log) => (c, a, o) => { if (c === '/usr/bin/tar') log.push(a[0]); return exec(c, a, o); };

test('unchanged projects are skipped; a changed file (even ignored by git) triggers a new archive', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const arch = path.join(dest(s.home), 'files', 'p1.tar.gz');
  const ino = fs.statSync(arch).ino;
  const log = [];
  await CB.backupNow({ home: s.home, state: s.state, exec: tarCalls(log), machine: 'm1' });
  assert.deepEqual(log, []); assert.equal(fs.statSync(arch).ino, ino);
  assert.equal(readDoc(s.home).projects[0].complete, true);
  w(path.join(s.proj, '.env'), 'SECRET=2');   // untracked change, same git HEAD and status
  await new Promise((r) => setTimeout(r, 20));
  fs.utimesSync(path.join(s.proj, '.env'), new Date(), new Date(Date.now() + 5000));
  await CB.backupNow({ home: s.home, state: s.state, exec: tarCalls(log), machine: 'm1' });
  assert.equal(log.length, 1);
  assert.equal(fs.readFileSync(path.join(unpack(s.home, 'files', 'p1'), '.env'), 'utf8'), 'SECRET=2');
});

test('archives are written to a .tmp file and renamed: a failing tar leaves no final or partial archive', async () => {
  const s = setup();
  const seen = [];
  const failing = (c, a, o) => {
    if (c !== '/usr/bin/tar') return exec(c, a, o);
    seen.push(a[1]); fs.writeFileSync(a[1], 'partial');   // the output tar was asked to write
    return Promise.reject(new Error('disk full'));
  };
  const r = await CB.backupNow({ home: s.home, state: s.state, exec: failing, machine: 'm1' });
  assert.ok(seen.every((x) => x.endsWith('.tar.gz.tmp')));
  assert.equal(r.problems.length >= 1, true);
  assert.ok(!fs.existsSync(path.join(dest(s.home), 'files', 'p1.tar.gz')) && !fs.existsSync(seen[0]));
  assert.equal(readDoc(s.home).projects[0].complete, false);
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const good = fs.readFileSync(path.join(dest(s.home), 'files', 'p1.tar.gz'));
  w(path.join(s.proj, 'more.txt'), 'm');
  await CB.backupNow({ home: s.home, state: s.state, exec: failing, machine: 'm1' });
  assert.ok(fs.readFileSync(path.join(dest(s.home), 'files', 'p1.tar.gz')).equals(good), 'the previous archive survives a failed rewrite');
});

test('an expected archive that is corrupt or missing is waiting for iCloud and is never replaced by a git clone', async () => {
  const s = setup();
  const bare = path.join(tmp(), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', s.proj, bare]);
  git(s.proj, 'remote', 'add', 'origin', bare);
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const archive = path.join(dest(s.home), 'files', 'p1.tar.gz');
  const good = fs.readFileSync(archive);
  fs.writeFileSync(archive, 'not a gzip archive');   // half-synced or damaged
  const base = tmp();
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
  assert.equal(r.results[0].status, 'waiting-icloud');
  assert.ok(!fs.existsSync(path.join(base, 'Alpha')), 'no clone, so a retry can still restore the real files');
  fs.rmSync(archive);   // not arrived at all
  const r2 = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
  assert.equal(r2.results[0].status, 'waiting-icloud');
  assert.deepEqual(r2.summary, { expected: 1, restored: 0, exists: 0, waiting: 1, failed: 0, manual: 0 });
  assert.ok(!fs.existsSync(path.join(base, 'Alpha')));
  fs.writeFileSync(archive, good);   // the archive arrives: the retry restores it, including ignored files
  const r3 = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
  assert.equal(r3.results[0].status, 'copied');
  assert.ok(fs.existsSync(path.join(base, 'Alpha', '.env')));
});

test('restore results list ids that are not in the backup, and account problems are not counted as projects', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1', 'ghost'], baseDir: tmp(), exec, accountsDir: tmp() });
  assert.ok(r.results.some((x) => x.id === 'ghost' && x.status === 'failed'));
  assert.equal(r.summary.expected, 2);
  assert.equal(r.summary.failed, 1);
  assert.equal(r.summary.restored, 1);
});

test('old per-file mirror backups are still restored and are replaced by an archive on the next backup', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const d = dest(s.home);
  for (const [kind, id] of [['files', 'p1'], ['sessions', 'p1'], ['accounts', 'acc2']]) {
    fs.cpSync(unpack(s.home, kind, id), path.join(d, kind, id), { recursive: true, verbatimSymlinks: true });
    fs.rmSync(path.join(d, kind, `${id}.tar.gz`));
  }
  const base = tmp(), accountsDir = tmp();
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir });
  assert.equal(r.results[0].status, 'copied'); assert.equal(r.results[0].sessions, 1);
  assert.ok(fs.existsSync(path.join(base, 'Alpha', '.env')) && fs.existsSync(path.join(accountsDir, 'acc2', 'settings.json')));
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  assert.ok(fs.existsSync(path.join(d, 'files', 'p1.tar.gz')) && !fs.existsSync(path.join(d, 'files', 'p1')));
  assert.ok(!fs.existsSync(path.join(d, 'sessions', 'p1')) && !fs.existsSync(path.join(d, 'accounts', 'acc2')));
});

test('tar exiting only because files vanished (Cannot stat) keeps the archive; other errors do not', async () => {
  const s = setup();
  const vanish = async (c, a, o) => { const r = await exec(c, a, o); if (c === '/usr/bin/tar') throw Object.assign(new Error('tar: ./.git/index.lock: Cannot stat: No such file or directory\ntar: Error exit delayed from previous errors.'), { code: 1 }); return r; };
  const r = await CB.backupNow({ home: s.home, state: s.state, exec: vanish, machine: 'm1' });
  assert.deepEqual(r.problems, []);
  assert.equal(readDoc(s.home).projects[0].complete, true);
  assert.ok(fs.existsSync(path.join(dest(s.home), 'files', 'p1.tar.gz')) && !fs.existsSync(path.join(dest(s.home), 'files', 'p1.tar.gz.tmp')));
  const mixed = async (c, a, o) => { const r2 = await exec(c, a, o); if (c === '/usr/bin/tar') throw Object.assign(new Error('tar: x: Cannot stat: No such file or directory\ntar: y: Permission denied'), { code: 1 }); return r2; };
  w(path.join(s.proj, 'changed.txt'), 'c');
  const r2 = await CB.backupNow({ home: s.home, state: s.state, exec: mixed, machine: 'm1' });
  assert.ok(r2.problems.length >= 1);
});

test('a failed or interrupted run keeps the previous good archive and its flags restorable', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const before = readDoc(s.home).projects[0];
  w(path.join(s.proj, 'changed.txt'), 'c');
  const seen = [];
  const failing = (c, a, o) => {
    if (c !== '/usr/bin/tar') return exec(c, a, o);
    const d = readDoc(s.home).projects[0]; seen.push([d.complete, d.hasFiles, d.fp]);   // the doc on disk while archiving
    return Promise.reject(new Error('disk full'));
  };
  await CB.backupNow({ home: s.home, state: s.state, exec: failing, machine: 'm1' });
  assert.ok(seen.length > 0 && seen.every((x) => x[0] === true && x[1] === true && x[2] === before.fp));
  const after = readDoc(s.home).projects[0];
  assert.equal(after.complete, true); assert.equal(after.hasFiles, true); assert.equal(after.fp, before.fp); assert.ok(after.error);
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec });
  assert.equal(r.results[0].status, 'copied');
});

test('restore: a bad account archive fails that account only; the other accounts and projects are committed', async () => {
  const s = setup();
  const cfg2 = path.join(tmp(), 'acct2'); w(path.join(cfg2, 'settings.json'), '{}');
  s.state.accounts.push({ id: 'acc3', label: 'Home', configDir: cfg2 });
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  fs.writeFileSync(path.join(dest(s.home), 'accounts', 'acc3.tar.gz'), 'garbage');
  const accountsDir = tmp(), base = tmp();
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir });
  assert.deepEqual(r.accounts.map((x) => x.id), ['acc2']);
  assert.deepEqual(r.results.map((x) => [x.id, x.status]), [['acc3', 'failed'], ['p1', 'copied']]);
  assert.ok(!fs.existsSync(path.join(accountsDir, 'acc3')) && fs.existsSync(path.join(accountsDir, 'acc2', 'settings.json')));
});

test('a ctime-only change (chmod) is noticed by the fingerprint', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const log = [];
  await CB.backupNow({ home: s.home, state: s.state, exec: tarCalls(log), machine: 'm1' });
  assert.deepEqual(log, []);
  await new Promise((r) => setTimeout(r, 30));
  fs.chmodSync(path.join(s.proj, '.env'), 0o600);   // changes ctime, not mtime
  await CB.backupNow({ home: s.home, state: s.state, exec: tarCalls(log), machine: 'm1' });
  assert.equal(log.length, 1);
});

test('restore rejects account ids and folder names from backup.json that are not a single safe path component', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const base = path.join(tmp(), 'base'), accountsDir = path.join(tmp(), 'accts');
  for (const bad of ['..', '.', '../evil', 'a/b']) {
    const doc = readDoc(s.home);
    doc.projects[0].folderName = bad; doc.accounts[0].id = bad;
    fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
    const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir });
    assert.ok(r.results.every((x) => x.status === 'failed'), bad); assert.equal(r.projects.length, 0); assert.equal(r.accounts.length, 0);
  }
  assert.ok(!fs.existsSync(base) && !fs.existsSync(accountsDir) && !fs.existsSync(path.join(path.dirname(base), 'evil')));
});

test('a hostile archive (../ and absolute entries) is never extracted outside the temp dir', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const src = tmp(); w(path.join(src, 'a.txt'), 'x'); w(path.join(src, 'b.txt'), 'y');
  const outside = path.join(tmp(), 'abs-evil.txt');
  execFileSync('/usr/bin/tar', ['-czPf', path.join(dest(s.home), 'files', 'p1.tar.gz'), '-C', src, '-s', '|^a.txt$|../escaped.txt|', '-s', `|^b.txt$|${outside}|`, 'a.txt', 'b.txt']);
  const root = tmp(), base = path.join(root, 'base'); fs.mkdirSync(base);
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
  assert.notEqual(r.results[0].status, 'copied');   // never restored; an unreadable expected archive waits rather than cloning
  assert.ok(!fs.existsSync(path.join(root, 'escaped.txt')) && !fs.existsSync(outside) && !fs.existsSync(path.join(base, 'Alpha')));
});

test('vanished-file tolerance needs exit code 1 and a readable archive; a killed or truncated tar never replaces the last good archive', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const good = path.join(dest(s.home), 'files', 'p1.tar.gz');
  const goodBytes = fs.readFileSync(good);
  const stderr = 'tar: x: Cannot stat: No such file or directory\ntar: Error exit delayed from previous errors.';
  const variants = {
    killed: async (c, a, o) => { await exec(c, a, o); throw Object.assign(new Error(stderr), { code: 1, signal: 'SIGKILL' }); },
    codeTwo: async (c, a, o) => { await exec(c, a, o); throw Object.assign(new Error(stderr), { code: 2 }); },
    truncated: async (c, a, o) => { await exec(c, a, o); const t = a[1]; fs.writeFileSync(t, fs.readFileSync(t).subarray(0, 40)); throw Object.assign(new Error(stderr), { code: 1 }); },
  };
  for (const [name, fake] of Object.entries(variants)) {
    w(path.join(s.proj, `c-${name}.txt`), name);
    const r = await CB.backupNow({ home: s.home, state: s.state, exec: (c, a, o) => (c === '/usr/bin/tar' ? fake(c, a, o) : exec(c, a, o)), machine: 'm1' });
    assert.ok(r.problems.length >= 1, name);
    assert.ok(fs.readFileSync(good).equals(goodBytes) && !fs.existsSync(`${good}.tmp`), name);
  }
});

test('projects of an account that failed to restore get no sessions now and are marked for a retry that places them', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const doc = readDoc(s.home);
  const accId = doc.projects[0].accountId;
  assert.ok(accId, 'fixture project has an account');
  const archive = path.join(dest(s.home), 'accounts', `${accId}.tar.gz`);
  const goodAccount = fs.readFileSync(archive);
  fs.writeFileSync(archive, 'garbage');
  const base = tmp(), accountsDir = tmp();
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir });
  assert.equal(r.accounts.length, 0);
  assert.ok(r.results.some((x) => x.id === accId && x.status === 'failed'));
  const res = r.results.find((x) => x.id === 'p1');
  assert.equal(res.status, 'copied'); assert.equal(res.sessionsPending, true); assert.equal(res.sessions, 0);
  assert.equal(r.projects[0].accountId, undefined);
  assert.ok(!fs.existsSync(path.join(accountsDir, accId)));
  // retry once the account archive is good again: the project exists, only the sessions are placed
  fs.writeFileSync(archive, goodAccount);
  const pendingSessions = [{ dir: res.dir, backupId: 'p1', accountId: accId }];
  const r2 = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir, pendingSessions });
  const res2 = r2.results.find((x) => x.id === 'p1');
  assert.equal(res2.status, 'exists'); assert.ok(res2.sessions >= 1); assert.equal(res2.accountId, accId);
  assert.ok(fs.existsSync(path.join(accountsDir, accId, 'projects', CB.encodePath(path.join(base, 'Alpha')))));
  // the main process saves the accountId and clears the pending record
  const first = CB.settleSessions([{ dir: res.dir, accountId: 'default' }], r.results, []);
  assert.deepEqual(first.pending, [{ dir: res.dir, backupId: 'p1', accountId: accId }]);
  const second = CB.settleSessions(first.projects, r2.results, first.pending);
  assert.equal(second.projects[0].accountId, accId); assert.deepEqual(second.pending, []);
});

test('the session retry only touches the project recorded as pending, never an unrelated folder with the same name', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const accId = readDoc(s.home).projects[0].accountId;
  const base = tmp(), accountsDir = tmp();
  w(path.join(base, 'Alpha', 'mine.txt'), 'unrelated');   // an existing, unrelated folder named like the backed-up project
  const r = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir });
  const res = r.results.find((x) => x.id === 'p1');
  assert.equal(res.status, 'exists'); assert.ok(!res.sessions);
  assert.ok(!fs.existsSync(path.join(accountsDir, accId, 'projects', CB.encodePath(path.join(base, 'Alpha')))));
  const other = [{ dir: path.join(base, 'Alpha'), backupId: 'someone-else', accountId: accId }];
  const r2 = await CB.restore({ backgroundMs: 0, home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir, pendingSessions: other });
  assert.ok(!r2.results.find((x) => x.id === 'p1').sessions);
});

test('verifyArchive rejects links that point outside the root and keeps relative links that stay inside', async () => {
  const mk = (name, setupFn) => {
    const src = tmp(); setupFn(src);
    const out = path.join(tmp(), `${name}.tar.gz`);
    execFileSync('/usr/bin/tar', ['-czf', out, '-C', src, '.']);
    return out;
  };
  const inside = mk('inside', (d) => { w(path.join(d, 'a.txt'), 'x'); fs.mkdirSync(path.join(d, 'sub')); fs.symlinkSync('a.txt', path.join(d, 'l1')); fs.symlinkSync('../a.txt', path.join(d, 'sub', 'l2')); fs.linkSync(path.join(d, 'a.txt'), path.join(d, 'hard.txt')); });
  const absSym = mk('abs', (d) => fs.symlinkSync('/etc/passwd', path.join(d, 'l')));
  const upSym = mk('up', (d) => { fs.mkdirSync(path.join(d, 'sub')); fs.symlinkSync('../../outside', path.join(d, 'sub', 'l')); });
  const upSymTop = mk('uptop', (d) => fs.symlinkSync('../outside', path.join(d, 'l')));
  assert.equal(await CB.verifyArchive(inside), true);
  assert.equal(await CB.verifyArchive(absSym), false);
  assert.equal(await CB.verifyArchive(upSym), false);
  assert.equal(await CB.verifyArchive(upSymTop), false);
  assert.equal(await CB.verifyArchive(absSym, { safe: false }), true);
});

test('verifyArchive parses symlink listings under a non-English locale', () => {
  const src = tmp(); w(path.join(src, 'a.txt'), 'x'); fs.symlinkSync('a.txt', path.join(src, 'l'));
  const out = path.join(tmp(), 'tr.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', out, '-C', src, '.']);
  const code = `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'cloud-backup.js'))}).verifyArchive(${JSON.stringify(out)}).then((ok) => process.exit(ok ? 0 : 3))`;
  execFileSync(process.execPath, ['-e', code], { env: { ...process.env, LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8' } });   // throws on a non-zero exit
});

test('verifyArchive rejects a symlink whose target hides an escape behind a second arrow', async () => {
  const src = tmp(); fs.symlinkSync('../x -> y', path.join(src, 'l'));
  const out = path.join(tmp(), 'arrow.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', out, '-C', src, '.']);
  assert.equal(await CB.verifyArchive(out), false);
});

test('no chosen folder and iCloud Drive off: backup root, backup and list all report icloud-off', async () => {
  const home = tmp();   // no iCloud folder under this home
  assert.throws(() => CB.resolveBackupRoot({ home }), (e) => e.code === 'icloud-off');
  await assert.rejects(CB.listBackups({ home, exec }), (e) => e.code === 'icloud-off');
  await assert.rejects(CB.backupNow({ home, state: { accounts: [], projects: [] }, exec, machine: 'm1' }), (e) => e.code === 'icloud-off');
  assert.ok(!fs.existsSync(path.join(home, 'Documents')), 'nothing was created as a fallback');
  assert.equal(CB.localDefaultFolder(home), path.join(home, 'Documents', 'Agent Office Backups'));
});

test('create:false reads a chosen folder without creating it', () => {
  const home = tmp(); const folder = path.join(home, 'nope');
  assert.equal(CB.resolveBackupRoot({ home, folder, create: false }).kind, 'chosen');
  assert.ok(!fs.existsSync(folder));
});

test('a backup folder inside a project is refused instead of archived into itself', async () => {
  const s = setup();
  const folder = path.join(s.proj, 'my-backups');
  fs.mkdirSync(folder);
  await assert.rejects(CB.backupNow({ home: s.home, folder, state: s.state, exec, machine: 'm1' }), (e) => e.code === 'folder-in-project');
});

test('projectHoldingBackup: refuses a backup folder equal to or inside a project, also through a symlink', () => {
  const base = fs.realpathSync(tmp());
  const proj = path.join(base, 'proj');
  fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
  const link = path.join(base, 'link');
  fs.symlinkSync(proj, link);
  const projects = [{ id: 'a', dir: proj }];
  try {
    assert.ok(CB.projectHoldingBackup(proj, projects));
    assert.ok(CB.projectHoldingBackup(path.join(proj, 'sub'), projects));
    assert.ok(CB.projectHoldingBackup(path.join(link, 'sub'), projects));
    assert.ok(CB.projectHoldingBackup(path.join(proj, 'not-yet-created'), projects));
    assert.strictEqual(CB.projectHoldingBackup(path.join(base, 'elsewhere'), projects), null);
    assert.strictEqual(CB.projectHoldingBackup(path.join(base, 'proj2'), projects), null);
    if (process.platform === 'darwin' || process.platform === 'win32') assert.ok(CB.projectHoldingBackup(path.join(base, 'PROJ', 'sub'), projects));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('runBackup throws folder-in-project when the backup folder is inside a project', async () => {
  const home = tmp(), proj = tmp();
  try {
    const folder = path.join(proj, 'backups');
    await assert.rejects(CB.backupNow({ home, folder, state: { accounts: [], projects: [{ id: 'a', name: 'A', dir: proj }] }, exec, machine: 'm1' }), (e) => e.code === 'folder-in-project');
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true }); }
});

test('unchanged projects keep the previous upload flag and a pending one is tracked again', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const d = path.join(dest(s.home));
  const sidecar = path.join(d, 'upload-state.json');
  // pretend the source Mac had not finished uploading p1 at the end of the first run
  fs.writeFileSync(sidecar, JSON.stringify({ format: 1, at: 1, total: 2, uploaded: 1, complete: false, items: { p1: false, other: true } }));
  const seen = [];
  const r = await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1', readUpload: async (paths) => { seen.push(...paths); return new Map(paths.map((p) => [p, { state: 'uploaded' }])); }, uploadPollMs: 20 });
  assert.ok(r.written.has('p1'), 'a skipped item still flagged not-uploaded is tracked again');
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'upload-state.json'), 'utf8')).items.other, true, 'unrelated flags survive the merge');
});
