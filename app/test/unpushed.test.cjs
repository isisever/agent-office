'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { GitUnavailable, countUnpushed, createUnpushed, runGit } = require('../src/unpushed');

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
const commit = (dir, msg) => git(dir, 'commit', '-q', '--allow-empty', '-m', msg);
function tmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-unpushed-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

test('counts commits ahead of the upstream, and those on no remote branch without one', async (t) => {
  const root = tmp(t);
  const bare = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  assert.equal(await countUnpushed(repo), 0); // no commits yet
  commit(repo, 'one');
  assert.equal(await countUnpushed(repo), 0); // no remote
  git(repo, 'remote', 'add', 'origin', bare);
  assert.equal(await countUnpushed(repo), 1); // a remote, nothing pushed
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  assert.equal(await countUnpushed(repo), 0);
  commit(repo, 'two');
  commit(repo, 'three');
  assert.equal(await countUnpushed(repo), 2);
  git(repo, 'checkout', '-q', '-b', 'feature'); // no upstream
  commit(repo, 'four');
  assert.equal(await countUnpushed(repo), 3);
});

test('a folder that is not a git repo counts 0', async (t) => {
  const d = tmp(t);
  assert.equal(await countUnpushed(d), 0);
  assert.equal(await countUnpushed(path.join(d, 'missing')), 0);
});

const fakeGit = (dir, answer) => {
  const calls = [];
  return { calls, git: async (d, args) => { calls.push(args); return args[1] === '--show-toplevel' ? dir : answer(args); } };
};

test('the cache re-reads only stale folders, asks for the top once and reports changes', async (t) => {
  const d = tmp(t);
  let at = 0;
  let value = '2';
  const f = fakeGit(d, () => value);
  const c = createUnpushed({ git: f.git, ttlMs: 10, now: () => at });
  assert.equal(c.get(d), 0);
  assert.equal(await c.refresh([d, d]), true);
  assert.equal(c.get(d), 2);
  assert.equal(await c.refresh([d]), false);
  assert.equal(f.calls.length, 2);
  at = 20;
  value = '0';
  assert.equal(await c.refresh([d]), true);
  assert.equal(c.get(d), 0);
  assert.equal(f.calls.filter((a) => a[1] === '--show-toplevel').length, 1);
  assert.ok(f.calls.some((a) => a.includes('--max-count=1000')));
});

test('a folder inside another repo counts 0', async (t) => {
  const root = tmp(t);
  const bare = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'remote', 'add', 'origin', bare);
  commit(repo, 'one');
  const sub = path.join(repo, 'sub');
  fs.mkdirSync(sub);
  const c = createUnpushed();
  await c.refresh([repo, sub]);
  assert.equal(c.get(repo), 1);
  assert.equal(c.get(sub), 0);
});

test('git that cannot run is never called again', async () => {
  for (const [err, stderr] of [[{ code: 'ENOENT' }, ''], [{ code: 1 }, 'xcode-select: note: No developer tools were found'], [{ code: 1 }, 'xcrun: error: invalid active developer path']]) {
    const exec = (_c, _a, _o, done) => done(Object.assign(new Error('failed'), err), '', stderr);
    let calls = 0;
    const c = createUnpushed({ git: (d, a) => { calls++; return runGit(d, a, exec); }, ttlMs: 0, failureTtlMs: 0 });
    await c.refresh(['a', 'b']);
    await c.refresh(['a', 'b']);
    assert.equal(calls, 1);
    await assert.rejects(runGit('a', ['remote'], exec), GitUnavailable);
  }
});

test('a timeout is cached longer than a success', async () => {
  let at = 0;
  let calls = 0;
  const c = createUnpushed({ git: async () => { calls++; throw new Error('timeout'); }, ttlMs: 10, failureTtlMs: 100, now: () => at });
  await c.refresh(['a']);
  at = 50;
  await c.refresh(['a']);
  assert.equal(calls, 1);
  at = 100;
  await c.refresh(['a']);
  assert.equal(calls, 2);
});
