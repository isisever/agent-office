const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const CB = require('../src/cloud-backup.js');

const ICLOUD = (home) => path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-'));
  fs.mkdirSync(ICLOUD(home), { recursive: true });
  const proj = path.join(home, 'work', 'alpha');
  fs.mkdirSync(path.join(proj, '.git', 'objects'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(proj, '.git', 'objects', 'blob'), 'x');
  fs.writeFileSync(path.join(proj, '.env'), 'DB_PASSWORD=ENVFILE\n');
  fs.writeFileSync(path.join(proj, 'wip.txt'), 'uncommitted');
  fs.mkdirSync(path.join(proj, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'node_modules', 'pkg', 'i.js'), '1');
  const sess = path.join(home, '.claude', 'projects', CB.encodePath(proj));
  fs.mkdirSync(path.join(sess, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(sess, 's1.jsonl'), '{"a":1}\n');
  fs.writeFileSync(path.join(sess, 'memory', 'MEMORY.md'), 'mem');
  fs.mkdirSync(path.join(home, '.claude', 'agent-office', 'facts'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'agent-office', 'facts', 'alpha.md'), 'facts');
  const state = {
    projects: [{ id: 'p1', dir: proj, name: 'Alpha', accountId: 'default', group: 'G', apiKey: 'sk-TOKEN', staffConfig: { token: 'TOKEN', role: 'dev' } }],
    accounts: [{ id: 'default', label: 'Work', configDir: '/x/.claude', oauthToken: 'TOKEN' }],
    anthropicApiKey: 'TOKEN',
  };
  const exec = async (cmd, args) => {
    if (args.includes('get-url')) return { stdout: 'git@example.com:a/alpha.git\n' };
    if (args.includes('--abbrev-ref')) return { stdout: 'main\n' };
    return { stdout: ' M f\n' };
  };
  return { home, proj, state, exec };
}
const dest = (home) => path.join(ICLOUD(home), 'Agent Office', 'backups', 'm1');

test('a backup includes .env and uncommitted files, excludes node_modules and tokens', async () => {
  const { home, state, exec } = setup();
  const r = await CB.backupNow({ home, state, exec, machine: 'm1' });
  const files = path.join(dest(home), 'files', 'p1');
  assert.equal(fs.readFileSync(path.join(files, '.env'), 'utf8'), 'DB_PASSWORD=ENVFILE\n');
  assert.ok(fs.existsSync(path.join(files, 'wip.txt')));
  assert.ok(fs.existsSync(path.join(files, '.git', 'HEAD')));
  assert.ok(!fs.existsSync(path.join(files, 'node_modules')));
  assert.ok(fs.existsSync(path.join(files, '.git', 'objects', 'blob')), 'the full .git, objects included');
  const text = fs.readFileSync(r.file, 'utf8');
  assert.ok(!text.includes('TOKEN'));
  const doc = JSON.parse(text);
  assert.equal(doc.projects[0].git.remote, 'git@example.com:a/alpha.git');
  assert.equal(doc.projects[0].settings.staffConfig.role, 'dev');
  assert.deepEqual(Object.keys(doc.accounts[0]).sort(), ['configDir', 'id', 'label']);
});

test('sessions, memory and facts are always included', async () => {
  const { home, state, exec } = setup();
  await CB.backupNow({ home, state, exec, machine: 'm1' });
  assert.ok(fs.existsSync(path.join(dest(home), 'sessions', 'p1', 's1.jsonl')));
  assert.equal(fs.readFileSync(path.join(dest(home), 'sessions', 'p1', 'memory', 'MEMORY.md'), 'utf8'), 'mem');
  assert.equal(fs.readFileSync(path.join(dest(home), 'facts', 'p1.md'), 'utf8'), 'facts');
});

async function backedUp() {
  const s = setup();
  await CB.backupNow({ home: s.home, state: s.state, exec: s.exec, machine: 's1'.replace('s1', 'm1') });
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cb2-'));
  fs.cpSync(path.join(s.home, 'Library'), path.join(other, 'Library'), { recursive: true });
  return { ...s, other, base: path.join(other, 'code') };
}

test('a restore copies files, re-encodes session paths, restores facts and lists accounts to sign in', async () => {
  const { other, base } = await backedUp();
  assert.equal(CB.listBackups({ home: other })[0].projects[0].name, 'Alpha');
  const calls = [];
  const r = await CB.restore({ home: other, machine: 'm1', ids: ['p1'], baseDir: base, exec: async (c, a) => { calls.push(a); } });
  const target = path.join(base, 'alpha');
  assert.equal(r.results[0].status, 'copied');
  assert.equal(fs.readFileSync(path.join(target, '.env'), 'utf8'), 'DB_PASSWORD=ENVFILE\n');
  assert.equal(calls.length, 0, 'files only, no git');
  const enc = path.join(other, '.claude', 'projects', CB.encodePath(target));
  assert.equal(fs.readFileSync(path.join(enc, 's1.jsonl'), 'utf8'), '{"a":1}\n');
  assert.ok(fs.existsSync(path.join(enc, 'memory', 'MEMORY.md')));
  assert.ok(fs.existsSync(path.join(other, '.claude', 'agent-office', 'facts', 'alpha.md')));
  assert.equal(r.projects[0].group, 'G');
  assert.equal(r.projects[0].dir, target);
  assert.equal(r.accounts[0].needsSignIn, true);
});

test('a restore clones with git (mocked exec) only when the file copy is missing', async () => {
  const { other, base } = await backedUp();
  fs.rmSync(path.join(dest(other), 'files'), { recursive: true });
  const calls = [];
  const r = await CB.restore({ home: other, machine: 'm1', ids: ['p1'], baseDir: base, exec: async (c, a) => { calls.push([c, ...a]); } });
  assert.equal(r.results[0].status, 'cloned');
  assert.deepEqual(calls[0].slice(0, 3), ['git', 'clone', '--branch']);
  assert.equal(calls[0][calls[0].length - 1], path.join(base, 'alpha'));
});

test('a restore skips existing folders', async () => {
  const { other, base } = await backedUp();
  fs.mkdirSync(path.join(base, 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(base, 'alpha', 'mine.txt'), 'keep');
  const r = await CB.restore({ home: other, machine: 'm1', ids: ['p1'], baseDir: base, exec: async () => { throw new Error('no exec'); } });
  assert.equal(r.results[0].status, 'exists');
  assert.equal(r.projects.length, 0);
  assert.equal(fs.readFileSync(path.join(base, 'alpha', 'mine.txt'), 'utf8'), 'keep');
  assert.ok(!fs.existsSync(path.join(base, 'alpha', '.env')));
});

test('a missing iCloud folder gives a clear error', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cb3-'));
  await assert.rejects(() => CB.backupNow({ home, state: { projects: [] } }), (e) => e.code === 'icloud-off' && /Turn on iCloud Drive/.test(e.message));
  assert.throws(() => CB.listBackups({ home }), (e) => e.code === 'icloud-off');
});

test('a restored real repo has the same HEAD, branches, stash and uncommitted changes', async () => {
  const { execFileSync } = require('child_process');
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cb4-'));
  fs.mkdirSync(ICLOUD(home), { recursive: true });
  const proj = path.join(home, 'work', 'real');
  fs.mkdirSync(proj, { recursive: true });
  g(proj, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(proj, 'a.txt'), '1');
  g(proj, 'add', '.'); g(proj, 'commit', '-qm', 'one');
  g(proj, 'branch', 'feature');
  fs.writeFileSync(path.join(proj, 'a.txt'), '2');
  g(proj, 'stash', '-q');
  fs.writeFileSync(path.join(proj, 'a.txt'), '3');
  const head = g(proj, 'rev-parse', 'HEAD');
  await CB.backupNow({ home, state: { projects: [{ id: 'p1', dir: proj, name: 'Real' }], accounts: [] }, machine: 'm1' });
  const base = path.join(home, 'new');
  const r = await CB.restore({ home, machine: 'm1', ids: ['p1'], baseDir: base, exec: async () => { throw new Error('no git'); } });
  const t = r.results[0].dir;
  assert.equal(r.results[0].status, 'copied');
  assert.equal(g(t, 'rev-parse', 'HEAD'), head);
  assert.match(g(t, 'branch'), /feature/);
  assert.match(g(t, 'stash', 'list'), /stash@\{0\}/);
  assert.match(g(t, 'status', '--porcelain'), /M a\.txt/);
  assert.match(g(t, 'log', '--oneline'), /one/);
});
