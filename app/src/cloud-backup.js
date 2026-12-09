// iCloud backup (v2): one tar.gz archive per project (files incl. .env, uncommitted work and the whole .git), per project's
// Claude session transcripts and memory, and per account config dir (without logins), plus backup.json (project list,
// settings, per-item fingerprints that let unchanged items be skipped) and the facts files, written to
// ~/Library/Mobile Documents/com~apple~CloudDocs/Agent Office/backups/<machine>/ through the file system. No Apple sign-in.
// iCloud is slow with many small files, hence archives (written to <name>.tmp, then renamed). Archives are made by async
// `tar` child processes (symlinks kept). The old per-file mirror format (files/<id>/) is still read when restoring and is
// deleted on the next backup of that item. The home dir, exec and clock are injected. Logins are never stored (OAuth
// tokens, keychain entries): accounts sign in again on the new Mac.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const FORMAT = 1;
// Regenerable dependency and build directories left out of a project copy (directories only, never inside .git).
const EXCLUDE_DIRS = ['node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', '.next', 'target'];
// Never copied from an account config dir: logins and token files, and the transcripts (stored per project instead).
// (`skipAccount`: `.claude.json*` also covers the rotating backups/.claude.json.backup.<ts> copies; /backups/ is skipped entirely.)
// A settings key holding a real secret value (not a setting merely named env, mcp, auth or key).
const SECRET_KEY = /(token|secret|password|passwd|api[_-]?key|credentials?)s?$/i;
const MAX_SLUG = 200;
const DOWNLOAD_TIMEOUT_MS = 120000;
const RESTORE_DEADLINE_MS = 10 * 60 * 1000;
const ITEM_WAIT_MS = 8000;
const JOB = require('./cloud-job.js');
let jobEmit = (_job) => {};
/** The one backup or restore job (state shown in the UI). */
/** True while a background watcher pass owns the job slot: its job updates stay hidden so the UI keeps a stable "waiting" state. */
let quietPass = false;
const jobs = JOB.createJobStore({ emit: (j) => { if (!quietPass) jobEmit(j); } });
/** Sets the function that receives every job update (main sends it to the windows). @param {(job: any) => void} fn */
const onJob = (fn) => { jobEmit = typeof fn === 'function' ? fn : () => {}; };
const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
let stopWatch = () => {};
/** Cancel token of the restore that is running now (one per run, so a cancel never leaks into later calls). */
const activeTokens = new Set();
/** Asks the running restore to stop waiting for iCloud downloads; the items not yet here are reported as waiting. */
const cancelWait = () => { for (const t of activeTokens) t.cancelled = true; };
/** The pending background watch (machine, ids, deadline) or null; main persists it so a quit does not drop the waiting items. */
let watchInfo = null;
const BRCTL_TIMEOUT_MS = 30000;

class BackupError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.code = code; }
}

const cloudRoot = (home) => path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
const backupsRoot = (home) => path.join(cloudRoot(home), 'Agent Office', 'backups');
/** Claude Code's folder name for a project path: NFC, non-alphanumerics become dashes, over 200 chars gets a hash suffix. */
function encodePath(dir) {
  const slug = String(dir).normalize('NFC').replace(/[^a-zA-Z0-9]/g, '-');
  if (slug.length <= MAX_SLUG) return slug;
  let h = 0;
  const nfc = String(dir).normalize('NFC');
  for (let i = 0; i < nfc.length; i++) h = ((h << 5) - h + nfc.charCodeAt(i)) | 0;
  return `${slug.slice(0, MAX_SLUG)}-${Math.abs(h).toString(36)}`;
}
const machineName = (host = os.hostname()) => String(host).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'mac';

async function writeAtomicAsync(file, data) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try { await fs.promises.writeFile(tmp, data); await fs.promises.rename(tmp, file); } catch (e) { await fs.promises.rm(tmp, { force: true }).catch(() => {}); throw e; }
}
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}

const LOCAL_DEFAULT = 'Agent Office Backups';
/** True when `p` lies inside iCloud Drive's container tree (~/Library/Mobile Documents): only there are upload watching and `brctl` meaningful. */
const inICloud = (p, home) => { const r = path.relative(path.join(home, 'Library', 'Mobile Documents'), path.resolve(p)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
const writableDir = (d) => { try { return fs.statSync(d).isDirectory() && (fs.accessSync(d, fs.constants.R_OK | fs.constants.W_OK), true); } catch { return false; } };
/** True when iCloud Drive's folder exists and can be read and written (not signed out or blocked). */
const icloudUsable = (home) => icloudProbe(cloudRoot(home)) !== 'off';
/**
 * 'ok' | 'off'. The folder is off only when it truly does not exist, is not a directory, or is plainly not writable (EACCES/EPERM/EROFS).
 * Transient errors while iCloud is busy syncing (timeouts, EAGAIN, EBUSY, EIO, EDEADLK...) never mean "off": they count as 'ok'.
 */
function icloudProbe(dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return 'off';
  } catch (e) { return e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? 'off' : 'ok'; }
  try { fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK); } catch (e) { return e && (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') ? 'off' : 'ok'; }
  return 'ok';
}

/** Async twin of icloudProbe (no event-loop blocking while iCloud is busy). */
async function icloudProbeAsync(dir) {
  try {
    if (!(await fs.promises.stat(dir)).isDirectory()) return 'off';
  } catch (e) { return e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? 'off' : 'ok'; }
  try { await fs.promises.access(dir, fs.constants.R_OK | fs.constants.W_OK); } catch (e) { return e && (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') ? 'off' : 'ok'; }
  return 'ok';
}

/** The local backup folder offered by "Use a local folder". Only ever used when the user picks it (saved as the chosen folder). */
const localDefaultFolder = (home = os.homedir()) => path.join(home, 'Documents', LOCAL_DEFAULT);

/**
 * Where backups live. Order: the folder the user chose, else iCloud Drive when it is usable. With no chosen folder and iCloud
 * Drive unusable this throws `icloud-off`: it never falls back to a local folder on its own (the user picks one deliberately).
 * A chosen folder that cannot be used is an error (never a silent switch to another place). The root holds one folder per machine.
 * `create: false` only reads: the chosen folder is not created (used when showing the location).
 * @param {{ home?: string, folder?: string, create?: boolean }} [o] @returns {{ root: string, kind: 'chosen'|'icloud', icloud: boolean }}
 */
function resolveBackupRoot({ home = os.homedir(), folder = '', create = true } = {}) {
  if (folder) {
    const root = path.resolve(folder);
    if (create) {
      try { fs.mkdirSync(root, { recursive: true }); } catch {}
      if (!writableDir(root)) throw new BackupError('folder-unavailable', `The backup folder is not available or not writable: ${root}`);
    }
    return { root, kind: 'chosen', icloud: inICloud(root, home) };
  }
  if (icloudUsable(home)) return { root: backupsRoot(home), kind: 'icloud', icloud: true };
  throw new BackupError('icloud-off', 'iCloud Drive is not available. Turn on iCloud Drive in System Settings, or choose a backup folder.');
}

/** Async twin of resolveBackupRoot for IPC paths (same results and errors, never blocks the main process). */
async function resolveBackupRootAsync({ home = os.homedir(), folder = '', create = true } = {}) {
  if (folder) {
    const root = path.resolve(folder);
    if (create) {
      try { await fs.promises.mkdir(root, { recursive: true }); } catch {}
      if (!writableDir(root)) throw new BackupError('folder-unavailable', `The backup folder is not available or not writable: ${root}`);
    }
    return { root, kind: 'chosen', icloud: inICloud(root, home) };
  }
  if ((await icloudProbeAsync(cloudRoot(home))) !== 'off') return { root: backupsRoot(home), kind: 'icloud', icloud: true };
  throw new BackupError('icloud-off', 'iCloud Drive is not available. Turn on iCloud Drive in System Settings, or choose a backup folder.');
}

/**
 * Free space check before packing. Returns `{ ok, free, need }`; `ok` is also true when the free space cannot be read.
 * @param {string} dir an existing directory on the target volume @param {number} need estimated archive bytes @param {(p: string) => any} [statfs]
 */
function checkDiskSpace(dir, need, statfs = (p) => fs.statfsSync(p)) {
  try { const s = statfs(dir); const free = Number(s.bavail) * Number(s.bsize); return { ok: !(free < need), free, need }; } catch { return { ok: true, free: -1, need }; }
}
const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;

/** A copy of a settings object without secret values (recursive). */
function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = scrub(x);
    return out;
  }
  return v;
}

/** @type {(cmd: any, args: any, opts: any) => Promise<any>} */
function defaultExec(cmd, args, opts) {
  return new Promise((resolve, reject) => execFile(cmd, args, { ...opts, maxBuffer: 8 * 1024 * 1024 }, (e, stdout, stderr) => (e ? reject(Object.assign(new Error(String(stderr || e.message)), { code: e.code, signal: e.signal })) : resolve({ stdout: String(stdout) }))));
}

/** Files iCloud has not downloaded yet appear as `.<name>.icloud` stubs. Async; returns at the first stub found. */
async function hasStubs(dir) {
  let entries = [];
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return false; }
  if (entries.some((e) => e.name.startsWith('.') && e.name.endsWith('.icloud'))) return true;
  for (const e of entries) if (e.isDirectory() && await hasStubs(path.join(dir, e.name))) return true;
  return false;
}
/**
 * True when `p` (a file or a directory tree) holds dataless files. macOS 14+ keeps an undownloaded iCloud file under its
 * real name with no local data, flagged `dataless` in `ls -O`; reading it blocks or returns nothing, so it counts as pending.
 * @param {string} p @param {Function} exec
 */
async function hasDataless(p, exec) {
  if (process.platform !== 'darwin' && exec === defaultExec) return false;
  let st;
  try { st = await fs.promises.lstat(p); } catch { return false; }
  try {
    const out = String((await exec('/bin/ls', ['-lO' + (st.isDirectory() ? 'R' : ''), p], {})).stdout || '');
    // Only the flags column counts (5th field of a long listing), never a file name that happens to contain "dataless".
    return out.split('\n').some((line) => { const f = line.trim().split(/\s+/); return /^[-dlbcps][rwxsStT-]{9}/.test(f[0] || '') && String(f[4] || '').split(',').includes('dataless'); });
  } catch { return true; }   // fail safe: when the state cannot be read, never treat the file as data
}
/** True while `p` (a file or a directory tree) still has iCloud placeholders: legacy `.name.icloud` stubs or dataless files. */
async function pending(p, exec = defaultExec) {
  if (fs.existsSync(path.join(path.dirname(p), `.${path.basename(p)}.icloud`))) return true;
  if (await hasStubs(p)) return true;
  return hasDataless(p, exec);
}
/**
 * Asks iCloud to download `dir` (brctl, with a timeout) and waits until no placeholders (stubs or dataless files) are left. Throws
 * `not-downloaded` when some remain after the wait, so placeholders are never copied or read as data.
 * @param {string} dir @param {any} [o]
 */
async function ensureDownloaded(dir, { exec = defaultExec, onProgress = null, timeoutMs = DOWNLOAD_TIMEOUT_MS, deadline = 0, kicked = false, isCancelled = () => false } = /** @type {any} */ ({})) {
  if (!(await pending(dir, exec))) return;
  if (onProgress) onProgress({ phase: 'downloading' });
  if (!kicked) { try { await exec('brctl', ['download', dir], { timeout: BRCTL_TIMEOUT_MS }); } catch {} }   // `kicked`: the caller already started this download
  const end = deadline || Date.now() + timeoutMs;   // a shared `deadline` bounds a whole batch of items
  while (Date.now() < end && !isCancelled() && await pending(dir, exec)) await new Promise((r) => setTimeout(r, Math.min(500, Math.max(10, timeoutMs / 4))));
  if (await pending(dir, exec)) throw new BackupError('not-downloaded', 'Some backup files are still in iCloud and not downloaded yet. Try again in a moment.');
}

/** rsync -a src/ → dest/. Only used to read the old per-file mirror format (`files/<id>/`). Exit 24 (files vanished mid-copy) counts as success. */
async function sync(exec, src, dest, rules = [], del = true) {
  fs.mkdirSync(dest, { recursive: true });
  try { await exec('rsync', ['-a', '--no-specials', '--no-devices', ...(del ? ['--delete'] : []), ...rules, `${src}/`, `${dest}/`], {}); } catch (e) { if (!(e && (e.code === 24 || e.code === '24'))) throw e; }
}

const TAR = '/usr/bin/tar';
const TAR_ENV = { ...process.env, COPYFILE_DISABLE: '1', LC_ALL: 'C' };   // no AppleDouble ._ files in archives; the C locale keeps `tar -tv` dates in one parseable form
/** Skip rule for project folders: regenerable directories anywhere (never inside .git, which is archived whole). */
const skipProject = (_rel, name, isDir) => isDir && EXCLUDE_DIRS.includes(name);
/** Canonical form of a path for comparing: realpath when it exists (else the resolved path), case-folded where the file system is case-insensitive. */
const canonPath = (p) => {
  let r = path.resolve(p);
  try { r = fs.realpathSync(r); } catch {}
  return process.platform === 'darwin' || process.platform === 'win32' ? r.toLowerCase() : r;
};
/** True when `child` is the same folder as `parent` or lies inside it (canonical compare). */
const isSameOrInside = (child, parent) => {
  const rel = path.relative(canonPath(parent), canonPath(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
/** The project (with a local folder) whose folder equals the backup folder or contains it, else null. @param {string} root @param {any[]} projects */
function projectHoldingBackup(root, projects) {
  for (const p of projects || []) if (p && p.dir && !p.hq && !p.remote && !p.staffOwner && isSameOrInside(root, p.dir)) return p;
  return null;
}
/** Like skipProject, and also leaves out the backup root when it lies inside the project (a backup must never archive itself). */
const skipProjectExcept = (projectDir, backupRoot) => {
  const root = canonPath(backupRoot);
  return (rel, name, isDir) => skipProject(rel, name, isDir) || (isDir && canonPath(path.join(projectDir, rel)) === root);
};
/** Skip rule for account config dirs: logins, token files, rotating backups and the per-project transcripts. */
const skipAccount = (rel, name) => name === '.credentials.json' || name.startsWith('.claude.json') || name.includes('token') || rel === 'projects' || rel === 'backups';

/**
 * Async walk of a folder (lstat, symlinks not followed). Returns the relative entries to archive (files, symlinks and
 * directories, `.` first), the newest mtime and the entry count. `skip(rel, name, isDir)` drops entries (not inside .git).
 * @param {string} root @param {(rel: string, name: string, isDir: boolean) => boolean} skip
 * @returns {Promise<{ list: string[], newest: number, newestC: number, count: number, bytes: number }>}
 */
async function walkTree(root, skip) {
  const list = ['.'];
  let newest = 0, newestC = 0, bytes = 0;
  try { const r = await fs.promises.lstat(root); newest = r.mtimeMs; newestC = r.ctimeMs; } catch {}
  /** @param {string} rel @param {boolean} inGit */
  const visit = async (rel, inGit) => {
    let entries = [];
    try { entries = await fs.promises.readdir(rel ? path.join(root, rel) : root, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!inGit && skip(r, e.name, e.isDirectory())) continue;
      let st;
      try { st = await fs.promises.lstat(path.join(root, r)); } catch { continue; }
      if (!st.isFile() && !st.isSymbolicLink() && !st.isDirectory()) continue;   // sockets, fifos, devices
      if (st.mtimeMs > newest) newest = st.mtimeMs;
      if (st.ctimeMs > newestC) newestC = st.ctimeMs;
      list.push(r);
      if (st.isFile()) bytes += st.size;
      if (st.isDirectory()) await visit(r, inGit || e.name === '.git');
    }
  };
  await visit('', false);
  return { list, newest, newestC, count: list.length, bytes };
}

/** True when tar exited with exactly code 1 (not killed) and only because some files disappeared (stderr has only "Cannot stat" / "No such file" lines). */
function vanishedOnly(e) {
  if (!e || e.code !== 1 || e.signal) return false;
  const lines = String((e && e.message) || '').split('\n').map((x) => x.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => /Cannot stat|No such file/.test(l) || /Error exit delayed from previous errors/.test(l)) && lines.some((l) => /Cannot stat|No such file/.test(l));
}

/**
 * Writes `out` (tar.gz of the walked entries, symlinks kept) through `<out>.tmp` and an atomic rename, so an interrupted
 * run never leaves a half archive under the final name.
 * @param {Function} exec @param {string} src @param {string} out @param {string[]} list
 */
async function makeArchive(exec, src, out, list) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.tmp`;
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ao-list-'));
  try {
    const listFile = path.join(scratch, 'list');
    await fs.promises.writeFile(listFile, `${list.join('\0')}\0`);
    await fs.promises.rm(tmp, { force: true });
    await exec(TAR, ['-czf', tmp, '-C', src, '--no-recursion', '--null', '-T', listFile], { env: TAR_ENV });
    await fs.promises.rename(tmp, out);
  } catch (e) {
    // files that vanished mid-run (lock files, temp files) are routine; but the archive must still be readable end to end before it replaces the last good one
    if (vanishedOnly(e) && fs.existsSync(tmp) && await verifyArchive(tmp, { safe: false })) { await fs.promises.rename(tmp, out); return; }
    await fs.promises.rm(tmp, { force: true }); throw e;
  } finally { await fs.promises.rm(scratch, { recursive: true, force: true }); }
}

/** Runs `tar <args> file`, feeding each output line to `onLine`; resolves true when tar exits 0. */
function tarLines(args, file, onLine) {
  return new Promise((resolve) => {
    const c = spawn(TAR, [...args, file], { stdio: ['ignore', 'pipe', 'ignore'], env: TAR_ENV });
    let rest = '';
    c.stdout.on('data', (d) => { const parts = (rest + d).split('\n'); rest = parts.pop() || ''; parts.forEach(onLine); });
    c.on('error', () => resolve(false));
    c.on('close', (code) => { onLine(rest); resolve(code === 0); });
  });
}
const LINK_LINE = /^([lh])\S*\s+\d+\s+\S+\s+\S+\s+\d+\s+\w{3}\s+\d+\s+(?:\d{2}:\d{2}|\d{4})\s+(.*)$/;
/** True when a `tar -tv` link line is unsafe: an absolute target, or a target that climbs out of the extraction root. Unparseable link lines count as unsafe. */
function unsafeLink(line) {
  if (line[0] !== 'l' && line[0] !== 'h') return false;
  const m = LINK_LINE.exec(line);
  if (!m) return true;
  const sep = m[1] === 'l' ? ' -> ' : ' link to ';
  if (m[2].split(sep).length > 2) return true;   // a name or target containing the separator is ambiguous: refuse it
  const at = m[1] === 'l' ? m[2].lastIndexOf(sep) : m[2].indexOf(sep);
  if (at < 0) return true;
  const name = m[2].slice(0, at), target = m[2].slice(at + sep.length);
  if (target.startsWith('/')) return true;
  const resolved = path.posix.normalize(m[1] === 'l' ? path.posix.join(path.posix.dirname(name), target) : target);
  return resolved === '..' || resolved.startsWith('../');
}

/**
 * True when `tar -tzf` can read the whole archive. Unless `safe` is false it also rejects absolute or `..` entry names and
 * hardlink/symlink entries whose target is absolute or climbs out of the root (a relative link that stays inside is fine).
 */
async function verifyArchive(file, { safe = true } = {}) {
  let unsafe = false;
  const names = await tarLines(['-tzf'], file, (n) => { if (safe && (n.startsWith('/') || n.split('/').includes('..'))) unsafe = true; });
  if (!names || unsafe) return false;
  if (!safe) return true;
  const ok = await tarLines(['-tvzf'], file, (l) => { if (unsafeLink(l)) unsafe = true; });
  return ok && !unsafe;
}
/** A single safe path component taken from backup.json (untrusted): not empty, `.`, `..` or containing a separator. */
const safeName = (v) => typeof v === 'string' && v !== '' && v !== '.' && v !== '..' && path.basename(v) === v;

/** Extracts an archive into a fresh temp dir next to `target`, then renames it into place (never overwrites `target`). */
async function extractTo(exec, archive, target, after) {
  const tmp = `${target}.restoring.tmp`;
  await fs.promises.rm(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    await exec(TAR, ['-xzf', archive, '-C', tmp], { env: TAR_ENV });
    if (after) await after(tmp);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(tmp, target);
  } catch (e) { await fs.promises.rm(tmp, { recursive: true, force: true }); throw e; }
}

/** Where a stored item lives in a backup: the archive, or the old per-file mirror dir; `stub` when iCloud has not downloaded it yet. */
async function locate(dir, kind, id) {
  const archive = path.join(dir, kind, `${id}.tar.gz`);
  const mirror = path.join(dir, kind, id);
  const exists = (f) => fs.promises.stat(f).then((st) => st, () => null);
  if ((await exists(archive)) || (await exists(path.join(dir, kind, `.${id}.tar.gz.icloud`)))) return { archive, mirror: null };
  const m = await exists(mirror);
  if (m && m.isDirectory()) return { archive: null, mirror };
  return null;
}
/** Removes old mirror dirs (and a stale temp) once the archive for the same item is in place. */
async function dropMirror(dir, kind, id) {
  await fs.promises.rm(path.join(dir, kind, id), { recursive: true, force: true });
}

/** @param {Function} exec */
async function git(exec, dir, args) {
  try { return String((await exec('git', ['--no-optional-locks', '-C', dir, ...args], {})).stdout || '').trim(); } catch { return ''; }
}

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

/** The account's Claude config dir (the default account uses ~/.claude). */
const configDirOf = (accounts, accountId, home) => (accounts || []).find((a) => a.id === accountId)?.configDir || path.join(home, '.claude');

/** The previous backup.json project entries (empty when there is none or it is unreadable). */
const UPLOAD_STATE_FILE = 'upload-state.json';
/**
 * Sidecar next to backup.json: which items iCloud has finished uploading from the source Mac. The other Mac reads it to tell
 * "not uploaded on the source yet" from "downloading". Merged with the previous sidecar so unchanged items keep their flag.
 * @param {string} dir machine folder @param {Map<string, {state: string}>} st @param {Map<string, {path: string}[]>} files @param {{total: number, uploaded: number}} sum
 */
const uploadWrites = new Map();   // sidecar file -> { queued, promise }: one write in flight per file, newest state wins
async function writeUploadState(dir, st, files, sum) {
  const file = path.join(dir, UPLOAD_STATE_FILE);
  const running = uploadWrites.get(file);
  if (running) { running.queued = { st, files, sum }; return running.promise; }   // a write is in flight: remember only the latest state
  const slot = { queued: null, promise: null };
  slot.promise = (async () => {
    try {
      let job = { st, files, sum };
      while (job) {
        let prev = {};
        try { prev = JSON.parse(await fs.promises.readFile(file, 'utf8')).items || {}; } catch {}
        const items = { ...prev };
        for (const [id, list] of job.files) items[id] = list.every((f) => (job.st.get(f.path) || {}).state === 'uploaded');
        await writeAtomicAsync(file, JSON.stringify({ format: 1, at: Date.now(), total: job.sum.total, uploaded: job.sum.uploaded, complete: job.sum.uploaded >= job.sum.total, items }));
        job = slot.queued; slot.queued = null;
      }
    } catch {} finally { uploadWrites.delete(file); }
  })();
  uploadWrites.set(file, slot);
  return slot.promise;
}
/** Reads the sidecar (async, never throws). Resolves to null when absent or not downloaded yet. @param {string} dir */
async function readUploadState(dir) {
  try { const d = JSON.parse(await fs.promises.readFile(path.join(dir, UPLOAD_STATE_FILE), 'utf8')); return d && typeof d.items === 'object' ? d : null; } catch { return null; }
}
/** Restore status of an item from the source's upload flags: 'not-uploaded' only when the sidecar says so explicitly. */
function sourceUploadState(state, id) { return state && state.items && state.items[id] === false ? 'not-uploaded' : 'ok'; }

function readPrevious(file) {
  try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return d && d.format === FORMAT && Array.isArray(d.projects) ? d : null; } catch { return null; }
}

/** Single in-flight backup: the daily timer and "Back up now" share one run. */
let inflight = null;

/**
 * Backs up every project, writing backup.json (atomically) with a `complete` flag per project. The run starts from the
 * previous backup.json and updates entries in place, so an interrupted run never drops projects it did not reach. A
 * project is marked in progress before it is synced; an error in one project is recorded and the run continues. A
 * project whose source folder is missing keeps its previous entry. Concurrent calls reuse the run already in flight.
 * `onProgress({ phase: 'project', i, n, name })` is sent before each project.
 * @param {{ home?: string, state: any, exec?: any, machine?: string, now?: () => number, onProgress?: any, timeoutMs?: number, uploadPollMs?: number, readUpload?: any, folder?: string }} o
 * @returns {Promise<{ file: string, at: number, projects: number, problems: { id: string, name: string, error: string }[], written: Map<string, { path: string, size: number }[]>, root: string, kind: string, icloud: boolean }>}
 */
function backupNow(o) {
  if (inflight) return inflight;
  if (!jobs.start('backup', []).started) throw new BackupError('busy', 'A backup or restore is already running.');   // claimed before the first await, so a restore cannot slip in
  stopWatch();   // a new run replaces the upload watch of the last one
  const run = runBackup(o).then((r) => {
    // done = written locally. The job ends now and the lock is free; iCloud's upload (only when the root is in iCloud) is a separate watch.
    const uploading = r.icloud && r.written.size > 0;
    jobs.finish({ uploading });
    if (uploading) { const at = jobs.current().startedAt; stopWatch(); stopWatch = JOB.watchUploads(jobs, at, r.written, { intervalMs: o.uploadPollMs, read: o.readUpload, onTick: (st, files, sum) => writeUploadState(path.dirname(r.file), st, files, sum) }); }
    return r;
  }, (e) => { jobs.finish({ error: String((e && e.message) || e).slice(0, 300) }); throw e; }).finally(() => { if (inflight === run) inflight = null; });
  inflight = run;
  return run;
}

/** @param {{ home?: string, state: any, exec?: any, machine?: string, now?: () => number, onProgress?: any, timeoutMs?: number, folder?: string, statfs?: (p: string) => any }} o */
async function runBackup({ home = os.homedir(), state, exec = defaultExec, machine = machineName(), now = Date.now, onProgress = undefined, timeoutMs = undefined, folder = '', statfs = undefined }) {
  const loc = await resolveBackupRootAsync({ home, folder });
  if (projectHoldingBackup(loc.root, state.projects)) throw new BackupError('folder-in-project', `The backup folder is inside a project folder: ${loc.root}. Choose a folder outside your projects.`);
  jobs.setLocation({ icloud: loc.icloud });
  const dir = path.join(loc.root, machine);
  fs.mkdirSync(dir, { recursive: true });
  for (const sub of ['', 'files', 'sessions', 'accounts']) {   // stale temp files of an interrupted run
    let names = [];
    try { names = await fs.promises.readdir(path.join(dir, sub)); } catch {}
    for (const f of names) if (f.endsWith('.tmp')) await fs.promises.rm(path.join(dir, sub, f), { recursive: true, force: true });
  }
  if (loc.icloud) await ensureDownloaded(path.join(dir, 'backup.json'), { exec, onProgress, timeoutMs: timeoutMs ?? DOWNLOAD_TIMEOUT_MS });   // only backup.json; archives are fetched only when restoring
  const list = (state.projects || []).filter((x) => x && x.dir && !x.hq && !x.remote && !x.staffOwner);
  const prev = readPrevious(path.join(dir, 'backup.json'));
  const prevAccounts = new Map((prev?.accounts || []).filter((a) => a && a.hasConfig).map((a) => [a.id, a]));   // hasConfig and fingerprint kept on every save
  const accounts = (state.accounts || []).map((a) => ({ id: a.id, label: a.label || a.name || a.id, configDir: a.configDir || '', ...(prevAccounts.has(a.id) ? { hasConfig: true, ...(prevAccounts.get(a.id).fp ? { fp: prevAccounts.get(a.id).fp } : {}), ...(prevAccounts.get(a.id).size ? { size: prevAccounts.get(a.id).size } : {}) } : {}) }));
  const { projects: _p, accounts: _a, ...other } = state;
  const at = now();
  const file = path.join(dir, 'backup.json');
  /** @type {any[]} */
  const entries = prev ? prev.projects : [];   // updated in place; projects not reached keep their previous entry
  const save = () => writeAtomic(file, JSON.stringify({ format: FORMAT, machine, at, settings: scrub(other), accounts, projects: entries }, null, 2));
  const problems = [];
  const prevById = new Map(entries.map((x) => [x && x.id, x]));
  for (const p of list) jobs.addItem({ id: p.id, name: p.name || path.basename(p.dir), bytes: (prevById.get(p.id)?.fsize || 0) + (prevById.get(p.id)?.ssize || 0) });
  /** Archives written by this run, by item id: iCloud uploads them after they are written. @type {Map<string, { path: string, size: number }[]>} */
  const written = new Map();
  /** Refuses to pack when the volume lacks room: the estimate is the last archive size when known, else the uncompressed size. */
  const spaceFor = async (where, bytes, lastSize) => {
    const need = Math.ceil(lastSize ? lastSize * 1.1 : bytes);
    const c = checkDiskSpace(where, need, statfs);
    if (!c.ok) throw new BackupError('no-space', `Not enough free disk space for this backup: about ${gb(need)} needed, ${gb(c.free)} free. Free some space or choose another backup folder.`);
  };
  const note = (id, file) => { const l = written.get(id) || []; l.push({ path: file, size: sizeOf(file) }); written.set(id, l); };
  // Unchanged (skipped) items keep the upload flag of the previous run; one still flagged not-uploaded is tracked again so it flips once iCloud finishes it
  const prevUp = (await readUploadState(dir))?.items || {};
  const keepTracked = (id, file) => { if (prevUp[id] === false) note(id, file); };
  const present = (kind, id) => fs.existsSync(path.join(dir, kind, `${id}.tar.gz`)) || fs.existsSync(path.join(dir, kind, `.${id}.tar.gz.icloud`));
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (onProgress) onProgress({ phase: 'project', i: i + 1, n: list.length, name: p.name || path.basename(p.dir) });
    const d = await describeProject(p, exec);
    jobs.update(d.id, { status: 'packing' });
    const at0 = entries.findIndex((x) => x && x.id === d.id);
    const old = at0 >= 0 ? entries[at0] : null;
    if (!fs.existsSync(p.dir)) {   // source folder gone: keep the previous entry and its flags untouched
      const msg = 'folder missing';
      problems.push({ id: d.id, name: d.name, error: msg });
      jobs.update(d.id, { status: 'failed', error: msg });
      if (at0 < 0) { entries.push({ ...d, hasFiles: false, complete: false, error: msg }); save(); }
      continue;
    }
    // The previous flags stay until the new archive is renamed into place, so an interrupted or failed run leaves the last good archive restorable.
    Object.assign(d, old ? { hasFiles: old.hasFiles === true, complete: old.complete === true, ...(old.fp ? { fp: old.fp } : {}), ...(old.sfp ? { sfp: old.sfp } : {}), ...(old.sessions ? { sessions: old.sessions } : {}), ...(old.fsize ? { fsize: old.fsize } : {}), ...(old.ssize ? { ssize: old.ssize } : {}) } : { hasFiles: false, complete: false });
    if (at0 >= 0) entries[at0] = d; else entries.push(d);
    try {
      const tree = await walkTree(p.dir, skipProjectExcept(p.dir, loc.root));
      const head = await git(exec, p.dir, ['rev-parse', 'HEAD']);
      const status = await git(exec, p.dir, ['status', '--porcelain']);
      const fp = crypto.createHash('sha1').update(`${head}\n${status}\n${tree.newest}\n${tree.newestC}\n${tree.count}`).digest('hex');
      const fileArchive = path.join(dir, 'files', `${d.id}.tar.gz`);
      let wrote = false;
      if (!(old && old.complete === true && old.fp === fp && present('files', d.id))) { await spaceFor(dir, tree.bytes, old?.fsize); await makeArchive(exec, p.dir, fileArchive, tree.list); wrote = true; note(d.id, fileArchive); d.fsize = sizeOf(fileArchive); }   // unchanged projects are skipped
      else { d.fsize = old.fsize || sizeOf(fileArchive); keepTracked(d.id, fileArchive); }
      jobs.update(d.id, { bytes: (d.fsize || 0) + (old?.ssize || 0) });
      await dropMirror(dir, 'files', d.id);
      d.fp = fp; d.hasFiles = true;
      d.complete = false;   // sessions and facts below finish this project
      const sess = path.join(configDirOf(state.accounts, p.accountId, home), 'projects', encodePath(p.dir));
      if (fs.existsSync(sess)) {
        const st = await walkTree(sess, () => false);
        const sfp = `${st.newest}:${st.newestC}:${st.count}`;
        const sessArchive = path.join(dir, 'sessions', `${d.id}.tar.gz`);
        if (!(old && old.sfp === sfp && present('sessions', d.id))) { await spaceFor(dir, st.bytes, old?.ssize); await makeArchive(exec, sess, sessArchive, st.list); wrote = true; note(d.id, sessArchive); d.ssize = sizeOf(sessArchive); }
        else { d.ssize = old.ssize || sizeOf(sessArchive); keepTracked(d.id, sessArchive); }
        await dropMirror(dir, 'sessions', d.id);
        d.sfp = sfp;
        d.sessions = (await fs.promises.readdir(sess)).filter((f) => f.endsWith('.jsonl')).length;
      } else { delete d.ssize; }   // the sessions folder is gone: no stale size from the previous run
      const facts = path.join(home, '.claude', 'agent-office', 'facts', `${d.folderName}.md`);
      if (fs.existsSync(facts)) { await fs.promises.mkdir(path.join(dir, 'facts'), { recursive: true }); await fs.promises.copyFile(facts, path.join(dir, 'facts', `${d.id}.md`)); }
      d.complete = true;
      jobs.update(d.id, { bytes: (d.fsize || 0) + (d.ssize || 0), status: wrote ? 'backed-up' : 'skipped-unchanged' });   // written and complete locally = done; iCloud's upload is reported separately
    } catch (e) { jobs.update(d.id, { status: 'failed', error: String((e && e.message) || e).slice(0, 300) }); written.delete(d.id); d.error = String((e && e.message) || e).slice(0, 300); problems.push({ id: d.id, name: d.name, error: d.error }); if (old) { d.complete = old.complete === true; d.hasFiles = old.hasFiles === true; if (old.fp) d.fp = old.fp; if (old.sfp) d.sfp = old.sfp; if (old.fsize) d.fsize = old.fsize; if (old.ssize) d.ssize = old.ssize; } }
    save();
  }
  for (const a of accounts) {   // account config without logins; the default ~/.claude is not portable
    if (!a.configDir || path.resolve(a.configDir) === path.join(home, '.claude') || !fs.existsSync(a.configDir)) continue;
    try {
      const tree = await walkTree(a.configDir, skipAccount);
      const fp = `${tree.newest}:${tree.newestC}:${tree.count}`;
      const aid = `account:${a.id}`;
      const acctArchive = path.join(dir, 'accounts', `${a.id}.tar.gz`);
      jobs.addItem({ id: aid, name: a.label });
      jobs.update(aid, { status: 'packing' });
      if (!(a.hasConfig && a.fp === fp && present('accounts', a.id))) { await spaceFor(dir, tree.bytes, a.size); await makeArchive(exec, a.configDir, acctArchive, tree.list); note(aid, acctArchive); a.size = sizeOf(acctArchive); jobs.update(aid, { status: 'backed-up', bytes: a.size }); }
      else { a.size = prevAccounts.get(a.id)?.size || sizeOf(acctArchive); jobs.update(aid, { status: 'skipped-unchanged', bytes: a.size }); }
      await dropMirror(dir, 'accounts', a.id);
      a.hasConfig = true; a.fp = fp;
    } catch (e) { jobs.update(`account:${a.id}`, { status: 'failed', error: String((e && e.message) || e).slice(0, 300) }); problems.push({ id: a.id, name: a.label, error: String((e && e.message) || e).slice(0, 300) }); }
  }
  save();
  return { file, at, projects: entries.length, problems, written, root: loc.root, kind: loc.kind, icloud: loc.icloud };
}

/**
 * @param {{ home?: string, exec?: any, onProgress?: any, timeoutMs?: number, folder?: string }} [o]
 * @returns {Promise<{ machine: string, at: number, notDownloaded?: boolean, projects: { id: string, name: string, remote: string, branch: string, dirty: boolean, sessions: number, hasFiles: boolean, complete: boolean }[] }[]>}
 */
async function listBackups({ home = os.homedir(), exec = defaultExec, onProgress, timeoutMs, folder = '' } = {}) {
  const loc = await resolveBackupRootAsync({ home, folder });
  const root = loc.root;
  const has = (f) => fs.promises.access(f).then(() => true, () => false);
  let names = [];
  try { names = await fs.promises.readdir(root); } catch {}
  const out = [];
  for (const machine of names) {
    const file = path.join(root, machine, 'backup.json');
    if (!(await has(file)) && !(await has(path.join(root, machine, '.backup.json.icloud')))) continue;
    try {
      if (loc.icloud) await ensureDownloaded(file, { exec, onProgress, timeoutMs: timeoutMs ?? DOWNLOAD_TIMEOUT_MS });   // only backup.json, not the whole tree
      const doc = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (doc.format !== FORMAT || !Array.isArray(doc.projects)) continue;
      if (loc.icloud && await has(path.join(root, machine, `.${UPLOAD_STATE_FILE}.icloud`))) { try { await exec('brctl', ['download', path.join(root, machine, UPLOAD_STATE_FILE)], { timeout: BRCTL_TIMEOUT_MS }); } catch {} }   // only a stub needs a download
      const up = await readUploadState(path.join(root, machine));
      out.push({ machine, at: doc.at || 0, ...(up ? { upload: { total: up.total, uploaded: up.uploaded, complete: up.complete === true, at: up.at || 0 } } : {}), projects: doc.projects.map((p) => ({ id: p.id, name: p.name, remote: p.git?.remote || '', branch: p.git?.branch || '', dirty: Boolean(p.git?.dirty), sessions: p.sessions || 0, hasFiles: Boolean(p.hasFiles), complete: p.complete === true, size: (p.fsize || 0) + (p.ssize || 0), source: sourceUploadState(up, p.id) })) });
    } catch { out.push({ machine, at: 0, notDownloaded: true, projects: [] }); }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Rewrites `"cwd":"<old>…` to the new folder inside restored transcripts. */
async function rewriteCwd(dir, oldDir, newDir) {
  if (oldDir === newDir) return;
  const esc = (s) => JSON.stringify(s).slice(1, -1);
  const re = new RegExp(`("cwd":")${esc(oldDir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=["/])`, 'g');
  for (const f of (await fs.promises.readdir(dir)).filter((x) => x.endsWith('.jsonl'))) {
    const file = path.join(dir, f);
    const text = await fs.promises.readFile(file, 'utf8');
    const next = text.replace(re, (_m, a) => a + esc(newDir));
    if (next !== text) writeAtomic(file, next);
  }
}

/**
 * Counts the outcome of a restore against what was asked for. `restored` = copied or cloned now; `exists` = already on this Mac
 * (a retry never touches those); `waiting` = still downloading from iCloud (press Restore again later).
 * @param {{ status: string, account?: boolean }[]} results @param {number} expected
 */
function restoreSummary(results, expected) {
  results = results.filter((r) => !r.account);   // account problems are listed, but never counted as projects
  const n = (...s) => results.filter((r) => s.includes(r.status)).length;
  return { expected, restored: n('copied', 'cloned'), exists: n('exists'), waiting: n('waiting-icloud'), failed: n('failed'), manual: n('manual', 'incomplete') };
}

/**
 * Restores the chosen projects of one backup. Only the chosen archives are downloaded from iCloud (`brctl download`, then
 * wait until the file is no longer a stub). An archive is verified with `tar -tzf`, extracted into a temp dir next to the
 * target and renamed into place; a missing or corrupt archive (or an incomplete project) falls back to git clone. The old
 * per-file mirror format (`files/<id>/`) is still read. Never overwrites an existing folder. Account config dirs come back
 * under `accountsDir/<id>` without logins (needsSignIn). Sessions go to the target account's config dir with the folder
 * path re-encoded and `cwd` rewritten.
 * @param {{ home?: string, machine: string, ids: string[], baseDir: string, exec?: any, itemWaitMs?: number, cancelToken?: { cancelled: boolean }, existingDirs?: string[], existingAccounts?: any[], pendingSessions?: { dir: string, backupId: string, accountId?: string }[], folder?: string, accountsDir?: string, newId?: () => string, onProgress?: any, timeoutMs?: number }} o
 * @returns {Promise<{ results: any[], projects: any[], accounts: any[], summary: ReturnType<typeof restoreSummary> }>}
 */
async function runRestore({ folder = '', home = os.homedir(), machine, ids, baseDir, exec = defaultExec, existingDirs = [], existingAccounts = [], pendingSessions = [], itemWaitMs = undefined, cancelToken = { cancelled: false }, accountsDir = path.join(home, '.agent-office-accounts'), newId = () => `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, onProgress, timeoutMs }) {
  const loc = await resolveBackupRootAsync({ home, folder });
  jobs.setLocation({ icloud: loc.icloud });
  const dir = path.join(loc.root, machine);
  const deadline = Date.now() + (timeoutMs ?? RESTORE_DEADLINE_MS);   // one deadline for the whole restore, not one wait per item
  let kicked = new Set();
  // Each item waits at most ITEM_WAIT_MS (bounded by the overall deadline): one slow archive must not eat the whole budget and starve the ones that are ready.
  const need = (p) => (loc.icloud ? ensureDownloaded(p, { exec, onProgress, deadline: Math.min(deadline, Date.now() + (itemWaitMs ?? ITEM_WAIT_MS)), kicked: kicked.has(p), isCancelled: () => cancelToken.cancelled }) : Promise.resolve());   // a local folder has nothing to download
  /** Downloads the archive (or old mirror dir) of one item. */
  const fetchItem = async (kind, id) => { const l = await locate(dir, kind, id); if (l) await need(l.archive || l.mirror); };
  if (loc.icloud) await ensureDownloaded(path.join(dir, 'backup.json'), { exec, onProgress, deadline, isCancelled: () => cancelToken.cancelled });   // the manifest gets the whole budget
  const upState = await readUploadState(dir);
  const waitDetail = (id) => (sourceUploadState(upState, id) === 'not-uploaded' ? 'not-uploaded-source' : 'downloading');
  let doc;
  try { doc = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8')); } catch { throw new BackupError('no-backup', `No usable backup found for ${machine} (it may not be downloaded from iCloud yet).`); }
  /** Copies one stored item (archive or old mirror) to `target` through a temp dir. @param {{archive: string|null, mirror: string|null}} l */
  const place = async (l, target, after) => {
    if (l.archive) return extractTo(exec, l.archive, target, after);
    const tmp = `${target}.restoring.tmp`;
    await fs.promises.rm(tmp, { recursive: true, force: true });
    try { await sync(exec, /** @type {string} */ (l.mirror), tmp, [], false); if (after) await after(tmp); fs.renameSync(tmp, target); } catch (e) { await fs.promises.rm(tmp, { recursive: true, force: true }); throw e; }
  };
  const accounts = [];
  const projects = [];
  const known = new Set(existingDirs);
  /** Only a project that an earlier restore left without sessions (recorded dir + backup id) may get them now, never another folder with the same name. */
  const retryable = (p, target) => pendingSessions.some((x) => x && x.dir === target && x.backupId === p.id);
  const chosen = doc.projects.filter((x) => ids.includes(x.id));
  const results = [];
  for (const id of ids) if (!chosen.some((x) => x.id === id)) { jobs.update(id, { status: 'failed', error: 'not in this backup' }); results.push({ id: String(id), name: String(id), status: 'failed', error: 'not in this backup' }); }
  for (const p of chosen) jobs.update(p.id, { name: p.name, bytes: (p.fsize || 0) + (p.ssize || 0) });
  const msg = (e) => String((e && e.message) || e).slice(0, 300);
  const folderOf = (p) => p.folderName || p.name;
  // Start every download at once (iCloud runs them in parallel); the waits below share one deadline.
  const wanted = [];
  for (const p of chosen) if (safeName(p.id)) for (const k of ['files', 'sessions']) { const l = await locate(dir, k, p.id); if (l && (k === 'sessions' || (p.complete === true && p.hasFiles))) wanted.push(l.archive || l.mirror); }
  if (loc.icloud) await Promise.all(wanted.map((w) => pending(w, exec).then((isP) => (isP ? exec('brctl', ['download', w], { timeout: BRCTL_TIMEOUT_MS }).then(() => { kicked.add(w); }, () => {}) : null))));
  // Phase 1, before anything is written: download and verify only what will actually be used. A problem fails that item only.
  const plans = [];   // accounts to restore
  for (const a of doc.accounts || []) {
    if (existingAccounts.some((x) => x.id === a.id)) continue;
    if (!safeName(a.id)) { results.push({ id: String(a.id), name: String(a.label || a.id), account: true, status: 'failed', error: 'unsafe account id in backup' }); continue; }
    const configDir = path.join(accountsDir, a.id);   // always a real folder, so the account is kept and shows "Sign in again"
    const plan = { a, configDir, l: null, error: '' };
    if (!fs.existsSync(configDir) && a.hasConfig) {
      try {
        jobs.addItem({ id: `account:${a.id}`, name: String(a.label || a.id), bytes: a.size || 0 });
        jobs.update(`account:${a.id}`, { status: 'downloading' });
        await fetchItem('accounts', a.id);
        plan.l = await locate(dir, 'accounts', a.id);
        if (plan.l && plan.l.archive && (!fs.existsSync(plan.l.archive) || !(await verifyArchive(plan.l.archive)))) throw new Error('account archive is missing or corrupt');
      } catch (e) { plan.error = msg(e); }
    }
    plans.push(plan);
  }
  const failedAccounts = new Set(plans.filter((x) => x.error).map((x) => x.a.id));   // projects of these accounts get no sessions now; a retry places them
  const sessionsDir = (p, target) => path.join(configDirOf([...existingAccounts, ...accounts, ...plans.filter((x) => !x.error).map((x) => ({ id: x.a.id, configDir: x.configDir }))], p.accountId, home), 'projects', encodePath(target));
  const downloadError = new Map();
  /** Chosen projects whose archive has not arrived from iCloud yet (or is only partly there): reported as waiting, never as manual or failed. */
  const waitingIds = new Set();
  for (const p of chosen) {
    if (!safeName(p.id) || !safeName(folderOf(p))) continue;   // reported as failed below
    const target = path.join(baseDir, folderOf(p));
    if (known.has(target) || fs.existsSync(target)) {   // reported as exists; only sessions that a failed account left behind may still need placing
      if (p.accountId && retryable(p, target) && !failedAccounts.has(p.accountId) && !fs.existsSync(sessionsDir(p, target))) { try { await fetchItem('sessions', p.id); } catch (e) { downloadError.set(p.id, msg(e)); } }
      continue;
    }
    try {
      jobs.update(p.id, { status: 'downloading' });
      if (p.complete === true && p.hasFiles) {
        await fetchItem('files', p.id);
        const got = await locate(dir, 'files', p.id);
        if (!got || (got.archive && !(fs.existsSync(got.archive) && await verifyArchive(got.archive)))) { waitingIds.add(p.id); jobs.update(p.id, { status: 'waiting-icloud', detail: waitDetail(p.id) }); continue; }   // the manifest syncs first, the archive follows; a missing or half-synced archive is never replaced by git clone
      }
      await fetchItem('sessions', p.id);
      await need(path.join(dir, 'facts', `${p.id}.md`));
      const locs = { files: await locate(dir, 'files', p.id), sessions: await locate(dir, 'sessions', p.id) };
      const real = ['files', 'sessions'].reduce((n, k) => n + sizeOf(locs[k]?.archive || ''), 0);
      if (real) jobs.update(p.id, { bytes: real });
    } catch (e) { if (e && e.code === 'not-downloaded') { waitingIds.add(p.id); jobs.update(p.id, { status: 'waiting-icloud', detail: waitDetail(p.id) }); } else downloadError.set(p.id, msg(e)); }
  }
  // Writes start here.
  for (const { a, configDir, l, error } of plans) {
    if (error) { results.push({ id: a.id, name: String(a.label || a.id), account: true, status: 'failed', error }); continue; }
    try {
      if (!fs.existsSync(configDir)) { if (l) await place(l, configDir); else fs.mkdirSync(configDir, { recursive: true }); }   // a failure must not leave an empty folder that later retries skip
    } catch (e) { results.push({ id: a.id, name: String(a.label || a.id), account: true, status: 'failed', error: msg(e) }); continue; }
    accounts.push({ id: a.id, label: a.label, configDir, needsSignIn: true });
    jobs.update(`account:${a.id}`, { status: 'restored' });
  }
  for (let i = 0; i < chosen.length; i++) {
    const p = chosen[i];
    if (onProgress) onProgress({ phase: 'project', i: i + 1, n: chosen.length, name: p.name });
    const res = { id: p.id, name: p.name };
    if (waitingIds.has(p.id)) { results.push({ ...res, status: 'waiting-icloud', detail: waitDetail(p.id) }); continue; }
    jobs.update(p.id, { status: 'extracting' });
    if (!safeName(p.id) || !safeName(folderOf(p))) { results.push({ ...res, status: 'failed', error: 'unsafe project id or folder name in backup' }); continue; }
    const target = path.join(baseDir, folderOf(p));
    const remote = p.git && p.git.remote;
    const stored = p.complete === true && p.hasFiles ? await locate(dir, 'files', p.id) : null;   // an incomplete copy is never used, but git clone can still work
    if (!stored && p.complete === true && p.hasFiles) { results.push({ ...res, status: 'waiting-icloud', detail: waitDetail(p.id) }); continue; }   // the expected archive vanished since the first pass: wait, never clone
    if (!stored && !remote) { results.push({ ...res, status: p.complete === true ? 'manual' : 'incomplete' }); continue; }
    if (known.has(target) || fs.existsSync(target)) {
      let placed = 0;
      try {   // retry: the account now exists but the sessions were never placed
        const l = p.accountId && retryable(p, target) && !failedAccounts.has(p.accountId) && !downloadError.has(p.id) ? await locate(dir, 'sessions', p.id) : null;
        const to = l ? sessionsDir(p, target) : '';
        if (l && !fs.existsSync(to) && (!l.archive || (fs.existsSync(l.archive) && await verifyArchive(l.archive)))) {
          await place(l, to, (tmp) => rewriteCwd(tmp, p.dir, target));
          placed = (await fs.promises.readdir(to)).filter((f) => f.endsWith('.jsonl')).length;
        }
      } catch (e) { res.error = msg(e).slice(0, 300); }
      results.push({ ...res, status: 'exists', dir: target, ...(placed ? { sessions: placed, accountId: p.accountId } : {}) });
      continue;
    }
    if (downloadError.has(p.id)) { results.push({ ...res, status: 'failed', error: downloadError.get(p.id) }); continue; }
    let status = '';
    try {
      if (stored && stored.archive && !(fs.existsSync(stored.archive) && await verifyArchive(stored.archive))) { results.push({ ...res, status: 'waiting-icloud', detail: waitDetail(p.id) }); continue; }   // expected archive unreadable: never replaced by a clone
      if (stored) { await place(stored, target); status = 'copied'; }
      if (!status) {   // archive missing or corrupt: fall back to git clone
        fs.mkdirSync(baseDir, { recursive: true });
        const branch = p.git.branch && p.git.branch !== 'HEAD' ? String(p.git.branch) : '';
        if (String(p.git.remote).startsWith('-') || branch.startsWith('-')) throw new Error('unsafe git remote or branch in backup');   // backup.json is untrusted input
        await exec('git', ['clone', ...(branch ? ['--branch', branch] : []), '--', p.git.remote, target], {});
        status = 'cloned';
      }
    } catch (e) { results.push({ ...res, status: 'failed', error: String((e && e.message) || e).slice(0, 300) }); continue; }
    let copied = 0;
    const pending = !!p.accountId && failedAccounts.has(p.accountId);   // the account could not be restored: leave sessions for a retry
    try {
      const l = pending ? null : await locate(dir, 'sessions', p.id);
      const to = path.join(configDirOf([...existingAccounts, ...accounts], p.accountId, home), 'projects', encodePath(target));
      if (l && (!l.archive || fs.existsSync(l.archive)) && !fs.existsSync(to) && (!l.archive || await verifyArchive(l.archive))) {
        await place(l, to, (tmp) => rewriteCwd(tmp, p.dir, target));
        copied = (await fs.promises.readdir(to)).filter((f) => f.endsWith('.jsonl')).length;
      }
      const factsFrom = path.join(dir, 'facts', `${p.id}.md`);
      const factsTo = path.join(home, '.claude', 'agent-office', 'facts', `${path.basename(target)}.md`);
      if (fs.existsSync(factsFrom) && !fs.existsSync(factsTo)) { await fs.promises.mkdir(path.dirname(factsTo), { recursive: true }); await fs.promises.copyFile(factsFrom, factsTo); }
    } catch (e) { res.error = String((e && e.message) || e).slice(0, 300); }
    known.add(target);
    projects.push({ ...(p.settings || {}), id: newId(), dir: target, name: p.name, ...(pending ? {} : { accountId: p.accountId }) });
    results.push({ ...res, status, dir: target, sessions: copied, ...(pending ? { sessionsPending: true, accountId: p.accountId } : {}) });
  }
  for (const r of results) {
    /** @type {any} */
    const done = r.status === 'failed' ? { status: 'failed', error: /** @type {any} */ (r).error || 'failed' } : r.status === 'waiting-icloud' ? { status: 'waiting-icloud' } : { status: 'restored', detail: r.status };
    jobs.update(r.id, done);
  }
  return { results, projects, accounts, summary: restoreSummary(results, ids.length) };
}

const BACKGROUND_WAIT_MS = 6 * 60 * 60 * 1000;   // how long archives still in iCloud keep being polled
const BACKGROUND_POLL_MS = 15000;
const WATCH_PASS_MS = 1500;   // the most one watcher pass holds the job slot
const sleepUnless = async (ms, token) => { for (let slept = 0; slept < ms && !token.cancelled; slept += 100) await new Promise((res) => setTimeout(res, Math.min(100, ms - slept))); };

/**
 * Lightweight background watcher: does NOT hold the job slot while it waits. When a pass finds the slot free it takes it briefly,
 * restores whatever has arrived from iCloud, and frees it again; a busy slot just means a retry on the next poll. Items whose source
 * Mac has not finished uploading (`not-uploaded-source`) are never polled. A failed pass is logged and polling goes on until the
 * deadline; the last error is reported if items are still unrestored then.
 * @returns {Promise<{ results: any[], projects: any[], accounts: any[], summary: any, notUploaded: string[], error?: string }>}
 */
async function watchWaiting({ base, results, projects, accounts, token, endAt, pollMs, onBatch, onDone, onWatch, total }) {
  const emit = (b) => { if (onBatch) { try { onBatch(b); } catch {} } };
  const polled = () => results.filter((x) => x.status === 'waiting-icloud' && x.detail !== 'not-uploaded-source').map((x) => x.id);
  const msg = (e) => String((e && e.message) || e).slice(0, 300);
  let lastError = '';
  const setInfo = () => { watchInfo = polled().length ? { machine: base.machine, ids: polled(), baseDir: base.baseDir, deadline: endAt } : null; if (onWatch) { try { onWatch(watchInfo); } catch {} } };
  setInfo();
  try {
    while (polled().length && !token.cancelled && Date.now() < endAt) {
      await sleepUnless(pollMs, token);
      if (token.cancelled || Date.now() >= endAt) break;
      const ids = polled();
      quietPass = true;   // set before start(): start() emits at once, and the pass must not show as a job
      if (!jobs.start('restore', ids.map((id) => ({ id, name: id }))).started) { quietPass = false; continue; }   // slot busy: retry on the next poll
      try {
        const r = await runRestore({ ...base, ids, cancelToken: token, timeoutMs: Math.min(WATCH_PASS_MS, pollMs),
          pendingSessions: base.getPendingSessions ? base.getPendingSessions() : base.pendingSessions,   // the live list, not the one from when the watch began
          existingDirs: [...(base.existingDirs || []), ...projects.map((p) => p.dir)], existingAccounts: [...(base.existingAccounts || []), ...accounts] });
        for (const x of r.results) { const k = results.findIndex((y) => y.id === x.id); if (k >= 0) results[k] = x; else results.push(x); }
        projects.push(...r.projects); accounts.push(...r.accounts);
        jobs.finish();
        if (r.results.some((x) => x.status !== 'waiting-icloud')) { emit(r); setInfo(); }
      } catch (e) {
        lastError = msg(e);
        console.error('restore watch pass failed:', lastError);
        jobs.finish();
      } finally { quietPass = false; }
    }
  } finally { activeTokens.delete(token); }
  const left = results.filter((x) => x.status === 'waiting-icloud');
  // The watcher is over (done, cancelled or deadline): always drop the watch state. A quit never cancels, so quit-resume still sees it set.
  watchInfo = null; if (onWatch) { try { onWatch(null); } catch {} }
  const out = { results, projects, accounts, summary: restoreSummary(results, total), notUploaded: results.filter((x) => x.status === 'waiting-icloud' && x.detail === 'not-uploaded-source').map((x) => x.id), ...(left.length && lastError ? { error: lastError } : {}) };
  if (onDone) { try { onDone(out); } catch {} }
  return out;
}

/**
 * Single in-flight restore (same guard as backup): a second call while a backup or restore runs throws `busy`.
 * Items that are ready restore at once (reported through `onBatch`) and the job slot is freed. Items still downloading from iCloud go to a
 * background watcher (`watchDone`) that does not hold the slot; `onDone` fires with the final result when the watcher ends.
 * Resolves with the first-pass results (waiting items included) plus `watchDone`.
 * @param {Parameters<typeof runRestore>[0] & { onBatch?: (r: any) => void, onDone?: (r: any) => void, onWatch?: (w: any) => void, getPendingSessions?: () => any[], backgroundMs?: number, pollMs?: number }} o
 */
async function restore(o) {
  if (watchInfo) throw new BackupError('restore-watching', 'An earlier restore is still waiting for iCloud files; cancel it first.');
  const started = jobs.start('restore', (o.ids || []).map((id) => ({ id, name: id })));
  if (!started.started) throw new BackupError('busy', 'A backup or restore is already running.');
  const token = { cancelled: false };
  activeTokens.add(token);
  const { onBatch, onDone, onWatch, backgroundMs = BACKGROUND_WAIT_MS, pollMs = BACKGROUND_POLL_MS, ...base } = o;
  let watching = false;
  try {
    const r = await runRestore({ ...base, cancelToken: token });
    const results = r.results.slice(), projects = r.projects.slice(), accounts = r.accounts.slice();
    if (onBatch) { try { onBatch(r); } catch {} }
    jobs.finish();   // the slot is free from here on, whatever is still waiting
    const out = { results, projects, accounts, summary: restoreSummary(results, (o.ids || []).length), watchDone: /** @type {Promise<any>} */ (Promise.resolve(null)) };
    out.watchDone = Promise.resolve({ results, projects, accounts, summary: out.summary, notUploaded: results.filter((x) => x.status === 'waiting-icloud' && x.detail === 'not-uploaded-source').map((x) => x.id) });   // no watcher needed
    if (results.some((x) => x.status === 'waiting-icloud' && x.detail !== 'not-uploaded-source') && !token.cancelled && backgroundMs > 0) {
      watching = true;
      out.watchDone = watchWaiting({ base: { ...base, machine: o.machine }, results, projects, accounts, token, endAt: Date.now() + backgroundMs, pollMs, onBatch, onDone, onWatch, total: (o.ids || []).length });
    }
    return out;
  } catch (e) { jobs.finish({ error: String((e && e.message) || e).slice(0, 300) }); throw e; } finally { if (!watching) activeTokens.delete(token); }
}

/** Resumes a persisted watch (after a restart): only the watcher, no first pass. Same options as `restore` plus `ids` that are still waiting. */
function resumeWatch(o) {
  const { onBatch, onDone, onWatch, backgroundMs = BACKGROUND_WAIT_MS, pollMs = BACKGROUND_POLL_MS, ...base } = o;
  const token = { cancelled: false };
  activeTokens.add(token);
  const results = (o.ids || []).map((id) => ({ id, status: 'waiting-icloud', detail: 'downloading' }));
  return watchWaiting({ base, results, projects: [], accounts: [], token, endAt: Date.now() + backgroundMs, pollMs, onBatch, onDone, onWatch, total: results.length });
}

/**
 * Keeps the retry bookkeeping of restore results: projects restored without sessions are recorded as pending; a retry that placed the
 * sessions links the project to its account and clears the record. Pure: returns new `projects` and `pending` lists.
 * @param {any[]} projects @param {any[]} results @param {{ dir: string, backupId: string, accountId?: string }[]} pending
 */
function settleSessions(projects, results, pending) {
  let next = pending.slice();
  let list = projects;
  for (const r of results) {
    if (r.sessionsPending && r.dir) next = [...next.filter((x) => x.dir !== r.dir), { dir: r.dir, backupId: r.id, accountId: r.accountId }];
    else if (r.status === 'exists' && r.accountId && r.sessions > 0 && next.some((x) => x.dir === r.dir && x.backupId === r.id)) {
      list = list.map((p) => (p.dir === r.dir ? { ...p, accountId: r.accountId } : p));
      next = next.filter((x) => x.dir !== r.dir);
    }
  }
  return { projects: list, pending: next };
}

module.exports = { resumeWatch, watchInfo: () => watchInfo, projectHoldingBackup, icloudProbe, icloudProbeAsync, resolveBackupRootAsync, writeUploadState, readUploadState, sourceUploadState, resolveBackupRoot, localDefaultFolder, checkDiskSpace, inICloud, stopUploadWatch: () => { stopWatch(); stopWatch = () => {}; }, currentJob: () => (quietPass ? null : jobs.current()), onJob, settleSessions, verifyArchive, restoreSummary, cancelWait, hasDataless, ensureDownloaded, backupNow, listBackups, restore, encodePath, machineName, scrub, BackupError, FORMAT, EXCLUDE_DIRS };
