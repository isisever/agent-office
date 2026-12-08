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
const exec = (c, a, o) => new Promise((res, rej) => (c === 'brctl' ? res({ stdout: '' }) : require('child_process').execFile(c, a, { ...o, maxBuffer: 1 << 24 }, (e, so, se) => (e ? rej(new Error(se || e.message)) : res({ stdout: String(so) })))));
void noBrctl;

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
  const f = path.join(dest(s.home), 'files', 'p1');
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
  assert.ok(fs.existsSync(path.join(d, 'sessions', 'p1', 's1.jsonl')) && fs.existsSync(path.join(d, 'sessions', 'p1', 'memory', 'm.md')));
  assert.ok(fs.existsSync(path.join(d, 'accounts', 'acc2', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(d, 'accounts', 'acc2', '.credentials.json')) && !fs.existsSync(path.join(d, 'accounts', 'acc2', 'my-token.txt')));
  assert.ok(!fs.existsSync(path.join(d, 'accounts', 'acc2', 'projects')));
});

test('restore: identical git repo, account kept without logins, sessions re-encoded with cwd rewritten', async () => {
  const s = setup();
  git(s.proj, 'stash', 'list');
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const base = tmp(); const accountsDir = tmp();
  const r = await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec, accountsDir, existingAccounts: [] });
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
  const r = await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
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
  const res = await CB.restore({ home: s.home, machine: 'm1', ids: ['p2'], baseDir: tmp(), exec });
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

test('missing iCloud folder gives an icloud-off error', async () => {
  await assert.rejects(() => CB.listBackups({ home: tmp(), exec }), (e) => e.code === 'icloud-off');
});

const readDoc = (home) => JSON.parse(fs.readFileSync(path.join(dest(home), 'backup.json'), 'utf8'));

test('account backup never stores .claude.json* (incl. rotating backups) or the backups dir', async () => {
  const s = setup();
  w(path.join(s.cfg, '.claude.json'), 'T1'); w(path.join(s.cfg, 'backups', '.claude.json.backup.1700000000'), 'T2');
  w(path.join(s.cfg, '.claude.json.backup.5'), 'T3'); w(path.join(s.cfg, 'keep.txt'), 'k');
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const a = path.join(dest(s.home), 'accounts', 'acc2');
  assert.ok(fs.existsSync(path.join(a, 'keep.txt')));
  assert.ok(!fs.existsSync(path.join(a, '.claude.json')) && !fs.existsSync(path.join(a, '.claude.json.backup.5')) && !fs.existsSync(path.join(a, 'backups')));
});

test('nested repo .git dirs keep build-named folders while build dirs outside .git are skipped', async () => {
  const s = setup();
  w(path.join(s.proj, 'vendor', 'inner', '.git', 'refs', 'heads', 'build', 'feat'), 'h');
  w(path.join(s.proj, 'vendor', 'inner', 'build', 'o.js'), 'o');
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const f = path.join(dest(s.home), 'files', 'p1', 'vendor', 'inner');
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
  // second run dies while syncing the first project
  const dying = (c, a, o) => (c === 'rsync' ? Promise.reject(new Error('killed')) : exec(c, a, o));
  await CB.backupNow({ home: s.home, state: s.state, exec: dying, machine: 'm1' });
  const doc = readDoc(s.home);
  assert.deepEqual(doc.projects.map((p) => p.id).sort(), ['p1', 'p2']);
  // a run that throws before reaching p2 (hard stop) still leaves p2 listed
  let n = 0;
  const stop = (c, a, o) => { if (c === 'rsync' && ++n === 2) throw new Error('hard stop'); return exec(c, a, o); };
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
  assert.ok(fs.existsSync(path.join(dest(s.home), 'files', 'p1', '.env')));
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
  const res = await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: base, exec });
  assert.equal(res.results[0].status, 'cloned');
  assert.ok(fs.existsSync(path.join(base, 'Alpha', 'a.txt')));
});

test('concurrent backupNow calls share one in-flight run', async () => {
  const s = setup();
  let rsyncs = 0;
  const counting = (c, a, o) => { if (c === 'rsync') rsyncs++; return exec(c, a, o); };
  const [a, b] = [CB.backupNow({ home: s.home, state: s.state, exec: counting, machine: 'm1' }), CB.backupNow({ home: s.home, state: s.state, exec: counting, machine: 'm1' })];
  assert.equal(a, b);
  await a;
  const once = rsyncs;
  await CB.backupNow({ home: s.home, state: s.state, exec: counting, machine: 'm1' });   // a later call starts a fresh run
  assert.equal(rsyncs, once * 2);
});

test('remaining iCloud stubs throw not-downloaded; brctl gets a timeout; stub scan is async', async () => {
  const s = setup();
  w(path.join(dest(s.home), 'files', 'p1', '.big.bin.icloud'), 'stub');
  const opts = [];
  const spy = (c, a, o) => { if (c === 'brctl') opts.push(o); return exec(c, a, o); };
  await assert.rejects(() => CB.backupNow({ home: s.home, state: s.state, exec: spy, machine: 'm1', timeoutMs: 100 }), (e) => e.code === 'not-downloaded');
  assert.ok(opts.length === 1 && opts[0].timeout > 0);
  w(path.join(dest(s.home), 'backup.json'), JSON.stringify({ format: 1, machine: 'm1', at: 1, accounts: [], projects: [{ id: 'p1', name: 'Alpha', folderName: 'Alpha', complete: true, hasFiles: true }] }));
  const rr = await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec: spy, timeoutMs: 100 });
  assert.equal(rr.results[0].status, 'failed'); assert.match(rr.results[0].error, /not downloaded/i);
  const l = await CB.listBackups({ home: s.home, exec: spy, timeoutMs: 100 });   // listing tolerates stubs
  assert.ok(Array.isArray(l));
});

test('an interrupted run keeps hasConfig for accounts on every save', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  assert.equal(readDoc(s.home).accounts[0].hasConfig, true);
  const seen = [];
  const dying = (c, a, o) => { if (c === 'rsync') { seen.push(readDoc(s.home).accounts[0].hasConfig); return Promise.reject(new Error('killed')); } return exec(c, a, o); };
  await CB.backupNow({ home: s.home, state: s.state, exec: dying, machine: 'm1' });
  assert.ok(seen.length > 0 && seen.every((x) => x === true));
});

test('restore always creates an account config dir so the account is kept', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  const doc = readDoc(s.home); doc.accounts[0].hasConfig = false;
  fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
  const accountsDir = path.join(tmp(), 'accts');
  const r = await CB.restore({ home: s.home, machine: 'm1', ids: [], baseDir: tmp(), exec, accountsDir });
  assert.equal(r.accounts[0].configDir, path.join(accountsDir, 'acc2'));
  assert.ok(fs.statSync(r.accounts[0].configDir).isDirectory()); assert.equal(r.accounts[0].needsSignIn, true);
  assert.equal(require('../src/accounts.js').normalizeAccounts(r.accounts).length, 2);
});

test('rsync exit 24 (files vanished) still completes the project', async () => {
  const s = setup();
  const vanish = async (c, a, o) => { const r = await exec(c, a, o); if (c === 'rsync') throw Object.assign(new Error('vanished'), { code: 24 }); return r; };
  const r = await CB.backupNow({ home: s.home, state: s.state, exec: vanish, machine: 'm1' });
  assert.deepEqual(r.problems, []);
  assert.equal(readDoc(s.home).projects[0].complete, true);
});

test('list waits only for backup.json; restore downloads only chosen items', async () => {
  const s = setup();
  const p2 = path.join(tmp(), 'Beta'); w(path.join(p2, 'b.txt'), 'b');
  s.state.projects.push({ id: 'p2', dir: p2, name: 'Beta' });
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  w(path.join(dest(s.home), 'files', 'p2', '.b.txt.icloud'), 'stub');   // belongs to the project we do not pick
  const l = await CB.listBackups({ home: s.home, exec, timeoutMs: 100 });
  assert.equal(l[0].projects.length, 2);
  const r = await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec, timeoutMs: 100 });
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
    const r = await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec });
    assert.equal(r.results[0].status, 'failed');
  }
  const doc = readDoc(s.home); doc.projects[0].complete = false; doc.projects[0].git = { remote: '/ok/repo', branch: 'main', dirty: false };
  fs.writeFileSync(path.join(dest(s.home), 'backup.json'), JSON.stringify(doc));
  let argv = null;
  await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec: (c, a, o) => { if (c === 'git') { argv = a; return Promise.reject(new Error('no')); } return exec(c, a, o); } });
  assert.deepEqual(argv.slice(0, 4), ['clone', '--branch', 'main', '--']);
});

test('restore: one project stuck on iCloud stubs fails alone and the others are still committed', async () => {
  const s = setup();
  const p2 = path.join(tmp(), 'Beta'); w(path.join(p2, 'b.txt'), 'b');
  s.state.projects.push({ id: 'p2', dir: p2, name: 'Beta' });
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  w(path.join(dest(s.home), 'files', 'p2', '.b.txt.icloud'), 'stub');
  const base = tmp();
  const r = await CB.restore({ home: s.home, machine: 'm1', ids: ['p2', 'p1'], baseDir: base, exec, timeoutMs: 100 });
  assert.deepEqual(r.results.map((x) => [x.id, x.status]), [['p1', 'copied'], ['p2', 'failed']]);
  assert.equal(r.projects.length, 1);
  assert.ok(!fs.existsSync(path.join(base, 'Beta')));   // nothing half-written, so a retry works
});

test('restore: a failing account download leaves no empty config folder behind', async () => {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec, machine: 'm1' });
  w(path.join(dest(s.home), 'accounts', 'acc2', '.x.icloud'), 'stub');
  const accountsDir = path.join(tmp(), 'accts');
  await assert.rejects(() => CB.restore({ home: s.home, machine: 'm1', ids: [], baseDir: tmp(), exec, accountsDir, timeoutMs: 100 }), (e) => e.code === 'not-downloaded');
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
  w(path.join(dest(s.home), 'files', 'p1', '.stale.icloud'), 'stub');
  const r = await CB.restore({ home: s.home, machine: 'm1', ids: ['p1'], baseDir: tmp(), exec, timeoutMs: 100 });
  assert.equal(r.results[0].status, 'cloned');
});
