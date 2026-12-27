'use strict';
// Local commits that are on no remote yet, per project folder. Read-only and local: it never runs a network command
// (no fetch), so the number is relative to the remote refs the repo already has.
const { execFile } = require('child_process');

const TTL_MS = 30000;

/** git -C dir args → trimmed stdout, or null when it fails (not a repo, no upstream, no commits, git missing). */
function runGit(dir, args) {
  return new Promise((resolve) => {
    execFile('git', ['--no-optional-locks', '-C', dir, ...args], {
      timeout: 10000, maxBuffer: 1 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

/**
 * Commits ahead of the upstream; without an upstream but with a remote, commits on no remote branch. Otherwise 0.
 * @param {string} dir @returns {Promise<number>}
 */
async function countUnpushed(dir, git = runGit) {
  let out = await git(dir, ['rev-list', '--count', '@{u}..HEAD']);
  if (out === null) {
    if (!(await git(dir, ['remote']))) return 0;
    out = await git(dir, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
  }
  return Number(out) || 0;
}

/** A cached count per folder. refresh() re-reads the stale ones, one at a time, and reports whether any count changed. */
function createUnpushed({ count = countUnpushed, ttlMs = TTL_MS, now = Date.now } = {}) {
  const cache = new Map(); // dir → { n, at }
  let running = false;
  return {
    /** @param {string} dir */
    get: (dir) => cache.get(dir)?.n || 0,
    /** @param {string[]} dirs */
    async refresh(dirs) {
      if (running) return false;
      running = true;
      let changed = false;
      try {
        for (const dir of new Set(dirs)) {
          const hit = cache.get(dir);
          if (hit && now() - hit.at < ttlMs) continue;
          const n = await count(dir).catch(() => 0);
          if (n !== (hit?.n || 0)) changed = true;
          cache.set(dir, { n, at: now() });
        }
      } finally { running = false; }
      return changed;
    },
  };
}

module.exports = { countUnpushed, createUnpushed };
