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
