'use strict';
// Local commits that are on no remote yet, per project folder. Read-only and local: it never runs a network command
// (no fetch), so the number is relative to the remote refs the repo already has.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const TTL_MS = 30000;
const FAILURE_TTL_MS = 5 * 60000;
/** The walk stops here; the window shows it as "999+". */
const MAX_COUNT = 1000;

/** git itself cannot run: not installed, or macOS without the Command Line Tools (its stub opens an install dialog). */
class GitUnavailable extends Error {}

/** @param {any} err @param {string} stderr */
const isUnavailable = (err, stderr) => err.code === 'ENOENT' || /xcrun|xcode-select|developer tools/i.test(`${stderr}\n${err.message}`);

/**
 * git -C dir args → trimmed stdout, or null when git says no (not a repo, no upstream, no commits). Throws
 * GitUnavailable when git cannot run, and the error itself on a timeout or a spawn failure.
 */
function runGit(dir, args, exec = execFile) {
  return new Promise((resolve, reject) => {
    exec('git', ['--no-optional-locks', '-C', dir, ...args], {
      timeout: 10000, maxBuffer: 1 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout).trim());
      if (isUnavailable(err, String(stderr || ''))) return reject(new GitUnavailable(err.message));
      return typeof err.code === 'number' && !err.killed ? resolve(null) : reject(err);
    });
  });
}

/** Whether two paths name the same folder (symlinks resolved; case ignored where the file system usually does). */
function sameFolder(a, b, platform = process.platform) {
  const norm = (p) => {
    let real = path.resolve(p);
    try { real = fs.realpathSync.native(real); } catch { /* keep the resolved path */ }
    return platform === 'win32' || platform === 'darwin' ? real.toLowerCase() : real;
  };
  return norm(a) === norm(b);
}

/**
 * Commits ahead of the upstream; without an upstream but with a remote, commits on no remote branch. Otherwise 0.
 * At most MAX_COUNT.
 * @param {string} dir @returns {Promise<number>}
 */
async function countUnpushed(dir, git = runGit) {
  const max = `--max-count=${MAX_COUNT}`;
  let out = await git(dir, ['rev-list', '--count', max, '@{u}..HEAD']);
  if (out === null) {
    if (!(await git(dir, ['remote']))) return 0;
    out = await git(dir, ['rev-list', '--count', max, 'HEAD', '--not', '--remotes']);
  }
  return Number(out) || 0;
}

/**
 * A cached count per folder. refresh() re-reads the stale ones, one at a time, and reports whether any count changed.
 * Only a folder that is the top of its own repo is counted (a folder inside another repo is 0). A folder that fails
 * is left alone for failureTtlMs; once git cannot run at all it is never called again.
 */
function createUnpushed({ git = runGit, ttlMs = TTL_MS, failureTtlMs = FAILURE_TTL_MS, now = Date.now } = {}) {
  const cache = new Map(); // dir → { n, until }
  const own = new Set(); // folders known to be the top of their repo
  let running = false;
  let unavailable = false;
  async function read(dir) {
    if (!own.has(dir)) {
      const top = await git(dir, ['rev-parse', '--show-toplevel']);
      if (!top || !sameFolder(top, dir)) return { n: 0, ttl: failureTtlMs };
      own.add(dir);
    }
    return { n: await countUnpushed(dir, git), ttl: ttlMs };
  }
  return {
    /** @param {string} dir */
    get: (dir) => cache.get(dir)?.n || 0,
    /** @param {string[]} dirs */
    async refresh(dirs) {
      if (running || unavailable) return false;
      running = true;
      let changed = false;
      try {
        for (const dir of new Set(dirs)) {
          const hit = cache.get(dir);
          if (hit && now() < hit.until) continue;
          let res;
          try {
            res = await read(dir);
          } catch (e) {
            if (e instanceof GitUnavailable) { unavailable = true; break; }
            res = { n: hit?.n || 0, ttl: failureTtlMs };
          }
          if (res.n !== (hit?.n || 0)) changed = true;
          cache.set(dir, { n: res.n, until: now() + res.ttl });
        }
      } finally { running = false; }
      return changed;
    },
  };
}

module.exports = { GitUnavailable, MAX_COUNT, runGit, sameFolder, countUnpushed, createUnpushed };
