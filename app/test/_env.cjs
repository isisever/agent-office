'use strict';
// Environmental skips shared by the tests: each is `{ skip: reason }` when the condition holds, else `{}`.
// Spread it into a test's options: test('name', { ...NO_GIT }, () => {}).
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const has = (cmd, args) => { try { return spawnSync(cmd, args, { stdio: 'ignore' }).status === 0; } catch { return false; } };
const symlinkWorks = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-sym-'));
  try { fs.symlinkSync(d, path.join(d, 'l')); return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); }
};
const gate = (ok, reason) => (ok ? {} : { skip: reason });

const NO_GIT = gate(has('git', ['--version']), 'git is not on PATH');
const NO_SH = gate(has('sh', ['-c', 'exit 0']), 'sh (Git Bash) is not on PATH');
const NO_SYMLINK = gate(symlinkWorks(), 'creating symlinks is not permitted here (EPERM)');

module.exports = { NO_GIT, NO_SH, NO_SYMLINK };
