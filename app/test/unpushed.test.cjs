'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { countUnpushed, createUnpushed } = require('../src/unpushed');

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

test('the cache re-reads only stale folders and reports changes', async () => {
  let at = 0;
  let value = 2;
  let calls = 0;
  const c = createUnpushed({ count: async () => { calls++; return value; }, ttlMs: 10, now: () => at });
  assert.equal(c.get('a'), 0);
  assert.equal(await c.refresh(['a', 'a']), true);
  assert.equal(c.get('a'), 2);
  assert.equal(await c.refresh(['a']), false);
  assert.equal(calls, 1);
  at = 20;
  value = 0;
  assert.equal(await c.refresh(['a']), true);
  assert.equal(c.get('a'), 0);
});
