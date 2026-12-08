// iCloud backup (v1): a full copy of each project folder (including .env and uncommitted work), the project list and
// settings, Claude session transcripts and project memory, and the Agent Office facts file, written to
// ~/Library/Mobile Documents/com~apple~CloudDocs/Agent Office/backups/<machine>/ through the file system. No Apple sign-in.
// Pure functions: the home dir, exec and clock are injected. Only logins are never stored (OAuth tokens, keychain
// entries): accounts are kept as label + config dir and sign in again on the new Mac.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const FORMAT = 1;
// Regenerable dependency and build directories left out of a project copy (matched by folder name at any depth).
// .git is always copied whole (objects, stashes, branches) so a restored project is identical.
const EXCLUDE_DIRS = ['node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', '.next', 'target'];
// Dropped from the stored app settings: logins and secrets (the project's own .env files are part of the folder copy).
const SECRET_KEY = /token|secret|password|passwd|apikey|api_key|credential|env|mcp|auth|key/i;

class BackupError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.code = code; }
}

const cloudRoot = (home) => path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
const backupsRoot = (home) => path.join(cloudRoot(home), 'Agent Office', 'backups');
/** Claude Code's folder name for a project path: every non-alphanumeric character becomes a dash. */
const encodePath = (dir) => String(dir).replace(/[^a-zA-Z0-9]/g, '-');
const machineName = (host = os.hostname()) => String(host).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'mac';

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}
/** The iCloud Drive folder must exist; otherwise iCloud Drive is off. */
function requireCloud(home) {
  let ok = false;
  try { ok = fs.statSync(cloudRoot(home)).isDirectory(); } catch {}
  if (!ok) throw new BackupError('icloud-off', 'iCloud Drive is not available. Turn on iCloud Drive in System Settings.');
}

/** A copy of a settings object without anything that looks like a secret (recursive). */
function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = scrub(x);
    return out;
  }
  return v;
}

/** Copies a folder to a temp sibling, then swaps it in (an existing `dest` is replaced only when `replace`). */
/** @param {string} src @param {string} dest @param {{ filter?: (src: string) => boolean, replace?: boolean }} [opts] */
function copyDirAtomic(src, dest, { filter, replace = false } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.cpSync(src, tmp, { recursive: true, filter });
    if (replace) fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
  } catch (e) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} throw e; }
}

/** @param {Function} exec (cmd, args, opts) => Promise<{ stdout: string }> */
async function git(exec, dir, args) {
  try { return String((await exec('git', ['-C', dir, ...args], {})).stdout || '').trim(); } catch { return ''; }
}

/** Filter for fs.cpSync: skips EXCLUDE_DIRS. */
const projectFilter = (root) => (src) => src === root || !EXCLUDE_DIRS.includes(path.basename(src));

async function describeProject(p, exec) {
  const git0 = { remote: '', branch: '', dirty: false };
  if (p.dir && fs.existsSync(path.join(p.dir, '.git'))) {
    git0.remote = await git(exec, p.dir, ['remote', 'get-url', 'origin']);
    git0.branch = await git(exec, p.dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    git0.dirty = (await git(exec, p.dir, ['status', '--porcelain'])) !== '';
  }
  const { id, dir, name, accountId, ...rest } = p;
  return { id, name: name || path.basename(p.dir || ''), dir, folderName: path.basename(p.dir || ''), accountId, settings: scrub(rest), git: git0 };
}

/**
 * Writes backup.json plus files/<id>/ (the project folder), sessions/<id>/ (transcripts and memory) and facts/<id>.md.
 * `state` is the app state ({ projects, accounts, ... }).
 * @returns {Promise<{ file: string, at: number, projects: number }>}
 */
/** @param {{ home?: string, state: any, exec?: Function, machine?: string, now?: () => number }} o */
async function backupNow({ home = os.homedir(), state, exec = defaultExec, machine = machineName(), now = Date.now }) {
  requireCloud(home);
  const dir = path.join(backupsRoot(home), machine);
  const projects = [];
  for (const p of (state.projects || []).filter((x) => x && x.dir && !x.hq && !x.remote && !x.staffOwner)) {
    const d = await describeProject(p, exec);
    d.hasFiles = false;
    if (fs.existsSync(p.dir)) {
      copyDirAtomic(p.dir, path.join(dir, 'files', d.id), { replace: true, filter: projectFilter(p.dir) });
      d.hasFiles = true;
    }
    const sess = path.join(home, '.claude', 'projects', encodePath(p.dir));
    if (fs.existsSync(sess)) { copyDirAtomic(sess, path.join(dir, 'sessions', d.id), { replace: true }); d.sessions = fs.readdirSync(sess).filter((f) => f.endsWith('.jsonl')).length; }
    const facts = path.join(home, '.claude', 'agent-office', 'facts', `${d.folderName}.md`);
    if (fs.existsSync(facts)) { fs.mkdirSync(path.join(dir, 'facts'), { recursive: true }); fs.copyFileSync(facts, path.join(dir, 'facts', `${d.id}.md`)); }
    projects.push(d);
  }
  const accounts = (state.accounts || []).map((a) => ({ id: a.id, label: a.label || a.name || a.id, configDir: a.configDir || '' }));
  const { projects: _p, accounts: _a, ...other } = state;
  const at = now();
  writeAtomic(path.join(dir, 'backup.json'), JSON.stringify({ format: FORMAT, machine, at, settings: scrub(other), accounts, projects }, null, 2));
  return { file: path.join(dir, 'backup.json'), at, projects: projects.length };
}

/** @returns {{ machine: string, at: number, projects: { id: string, name: string, remote: string, branch: string, dirty: boolean, sessions: number, hasFiles: boolean }[] }[]} */
function listBackups({ home = os.homedir() } = {}) {
  requireCloud(home);
  const root = backupsRoot(home);
  let names = [];
  try { names = fs.readdirSync(root); } catch {}
  const out = [];
  for (const machine of names) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(root, machine, 'backup.json'), 'utf8'));
      if (doc.format !== FORMAT || !Array.isArray(doc.projects)) continue;
      out.push({ machine, at: doc.at || 0, projects: doc.projects.map((p) => ({ id: p.id, name: p.name, remote: p.git?.remote || '', branch: p.git?.branch || '', dirty: Boolean(p.git?.dirty), sessions: p.sessions || 0, hasFiles: Boolean(p.hasFiles) })) });
    } catch {}
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * Restores the chosen projects of one backup. Never overwrites an existing folder. The folder copy is preferred; git clone
 * is only the fallback when the copy is missing. Returns the project entries to add to the app state (settings restored,
 * new id/dir), the backed-up accounts (they must sign in again) and a per-project result.
 * @returns {Promise<{ results: { id: string, name: string, status: string, dir?: string, error?: string, sessions?: number }[], projects: any[], accounts: any[] }>}
 */
/** @param {{ home?: string, machine: string, ids: string[], baseDir: string, exec?: Function, existingDirs?: string[], newId?: () => string }} o */
async function restore({ home = os.homedir(), machine, ids, baseDir, exec = defaultExec, existingDirs = [], newId = () => `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }) {
  requireCloud(home);
  const dir = path.join(backupsRoot(home), machine);
  let doc;
  try { doc = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8')); } catch { throw new BackupError('no-backup', `No backup found for ${machine}.`); }
  /** @type {any[]} */
  const results = [];
  const projects = [];
  const known = new Set(existingDirs);
  for (const p of doc.projects.filter((x) => ids.includes(x.id))) {
    const target = path.join(baseDir, p.folderName || p.name);
    const res = { id: p.id, name: p.name };
    if (known.has(target) || fs.existsSync(target)) { results.push({ ...res, status: 'exists', dir: target }); continue; }
    const files = path.join(dir, 'files', p.id);
    let status;
    try {
      if (p.hasFiles && fs.existsSync(files)) {
        copyDirAtomic(files, target);
        status = 'copied';
      } else if (p.git && p.git.remote) {
        fs.mkdirSync(baseDir, { recursive: true });
        await exec('git', ['clone', ...(p.git.branch && p.git.branch !== 'HEAD' ? ['--branch', p.git.branch] : []), p.git.remote, target], {});
        status = 'cloned';
      } else { results.push({ ...res, status: 'manual' }); continue; }
    } catch (e) { results.push({ ...res, status: 'failed', error: String((e && e.message) || e).slice(0, 300) }); continue; }
    let copied = 0;
    const from = path.join(dir, 'sessions', p.id);
    const to = path.join(home, '.claude', 'projects', encodePath(target));
    if (fs.existsSync(from) && !fs.existsSync(to)) { copyDirAtomic(from, to); copied = fs.readdirSync(to).filter((f) => f.endsWith('.jsonl')).length; }
    const factsFrom = path.join(dir, 'facts', `${p.id}.md`);
    const factsTo = path.join(home, '.claude', 'agent-office', 'facts', `${path.basename(target)}.md`);
    if (fs.existsSync(factsFrom) && !fs.existsSync(factsTo)) { fs.mkdirSync(path.dirname(factsTo), { recursive: true }); fs.copyFileSync(factsFrom, factsTo); }
    known.add(target);
    projects.push({ ...(p.settings || {}), id: newId(), dir: target, name: p.name, accountId: p.accountId });
    results.push({ ...res, status, dir: target, sessions: copied });
  }
  return { results, projects, accounts: (doc.accounts || []).map((a) => ({ ...a, needsSignIn: true })) };
}

function defaultExec(cmd, args, opts) {
  return new Promise((resolve, reject) => execFile(cmd, args, { ...opts, maxBuffer: 8 * 1024 * 1024 }, (e, stdout, stderr) => (e ? reject(new Error(String(stderr || e.message))) : resolve({ stdout: String(stdout) }))));
}

module.exports = { backupNow, listBackups, restore, encodePath, machineName, scrub, BackupError, FORMAT, EXCLUDE_DIRS };
