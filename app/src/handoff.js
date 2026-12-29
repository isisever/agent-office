// Project handoff (contract v3.29): the git and file parts. No Electron, no network: src/link.js carries the bytes,
// src/link-host.js runs the flow, main.js stops and starts the tabs. Tested in app/test/link.test.cjs.
//
// Sender: snapshotWip commits the working tree (tracked changes and untracked, not ignored, files) on a new branch
// `agent-office/handoff-<time>` through a temporary index, so the current branch, the real index and the working
// tree stay exactly as they were. prepareCode sends it as a git bundle over the link whenever the bundle fits the
// 200 MB cap; only a larger one is pushed to the project's remote (after the person confirms the URL), and that
// remote branch is deleted again once the receiver applied it. packSession gathers the project's Claude
// transcripts, memory, facts file and settings (never logins or env).
// Receiver: receiveCode fetches the branch (remote or bundle) into the chosen folder (a new folder is initialised),
// restoreWip puts the WIP back as uncommitted changes when the folder is clean and on the same commit, else leaves
// only the branch; writeSession writes the session files under the receiving account, old folder → new folder.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const readline = require('readline');
const C = require('./link-core.js');
const S = require('./handoff-stream.js');

const BRANCH_PREFIX = 'agent-office/handoff-';
const AREAS = ['projects', 'memory', 'facts'];
const TEXT = /\.(jsonl|json|md|txt)$/i;
const MAX_FILES = 5000;

const gitEnv = (env) => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', ...env });
/** Runs git synchronously in dir; throws on failure. */
function git(dir, args, { env = {}, timeout = 120000 } = {}) {
  return execFileSync('git', args, { cwd: dir, env: gitEnv(env), timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).toString().trim();
}
const tryGit = (dir, args, o) => { try { return git(dir, args, o); } catch { return null; } };
/** Runs git without blocking (push and fetch may take long). Resolves true when it exits 0. */
const gitAsync = (dir, args, timeout = 300000) => new Promise((resolve) => {
  execFile('git', args, { cwd: dir, env: gitEnv({}), timeout, maxBuffer: 4 * 1024 * 1024 }, (err) => resolve(!err));
});

/** A remote URL without a password or token in it (https://user:token@host → https://host). */
const safeRemote = (url) => String(url || '').trim().replace(/^(https?:\/\/)[^@/]+@/i, '$1');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
/** Claude Code's folder name for a project path (config/projects/<slug>). */
const slugOf = (dir) => String(dir).normalize('NFC').replace(/[^a-zA-Z0-9]/g, '-');
const stamp = (t) => new Date(t).toISOString().replace(/[^0-9]/g, '').slice(0, 17);

/** What git knows about a folder, or null when it is not in a git work tree. */
function gitInfo(dir) {
  if (!fs.existsSync(dir) || tryGit(dir, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  const head = tryGit(dir, ['rev-parse', '--verify', '-q', 'HEAD']) || '';
  const branch = tryGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD']) || '';
  const remoteName = (branch && tryGit(dir, ['config', `branch.${branch}.remote`])) || (tryGit(dir, ['remote']) || '').split('\n')[0] || '';
  const remote = remoteName ? safeRemote(tryGit(dir, ['remote', 'get-url', remoteName])) : '';
  const root = head ? (tryGit(dir, ['rev-list', '--max-parents=0', 'HEAD']) || '').split('\n').pop() || '' : '';
  const dirty = (tryGit(dir, ['status', '--porcelain']) || '') !== '';
  const top = tryGit(dir, ['rev-parse', '--show-toplevel']) || dir;
  return { head, branch, remoteName, remote, root, dirty, top };
}

/**
 * Commits the working tree on a new WIP branch without touching the current branch, index or files.
 * @returns {{ wip: string, commit: string, tree: string, base: string, branch: string, remote: string, remoteName: string, root: string, dirty: boolean, top: string } | null}
 */
function snapshotWip(dir, { now = Date.now } = {}) {
  const info = gitInfo(dir);
  if (!info) return null;
  const tree = worktreeTree(info);
  const ident = tryGit(info.top, ['config', 'user.email']) ? {} : { GIT_AUTHOR_NAME: 'Agent Office', GIT_AUTHOR_EMAIL: 'agent-office@localhost', GIT_COMMITTER_NAME: 'Agent Office', GIT_COMMITTER_EMAIL: 'agent-office@localhost' };
  const commit = git(info.top, ['commit-tree', tree, ...(info.head ? ['-p', info.head] : []), '-m', `Agent Office handoff: work in progress on ${info.branch || 'a detached HEAD'}`], { env: ident });
  const wip = `${BRANCH_PREFIX}${stamp(now())}`;
  git(info.top, ['update-ref', `refs/heads/${wip}`, commit]);
  return { wip, commit, tree, base: info.head, branch: info.branch, remote: info.remote, remoteName: info.remoteName, root: info.root, dirty: info.dirty, top: info.top };
}

/** The tree of the working tree as it is now (tracked and untracked, not ignored), through a temporary index. */
function worktreeTree(info) {
  const gitDir = git(info.top, ['rev-parse', '--absolute-git-dir']);
  const tmpIndex = path.join(gitDir, `agent-office-handoff-${process.pid}-${crypto.randomBytes(4).toString('hex')}.index`);
  try {
    const env = { GIT_INDEX_FILE: tmpIndex };
    if (info.head) git(info.top, ['read-tree', info.head], { env });
    git(info.top, ['add', '-A'], { env });
    return git(info.top, ['write-tree'], { env });
  } finally {
    fs.rmSync(tmpIndex, { force: true });
  }
}

/** What a handoff leaves behind: the git-ignored files of the folder (a whole ignored folder is one entry, `dir/`). */
function ignoredFiles(dir) {
  try { return git(dir, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']).split('\0').filter(Boolean); } catch { return []; }
}

/** 'changed' when the folder's HEAD or files differ from the snapshot (work done during the transfer), else null. */
function changedSince(snap, dir) {
  const info = gitInfo(dir);
  if (!info || info.head !== snap.base) return 'changed';
  try { return worktreeTree(info) === snap.tree ? null : 'changed'; } catch { return 'changed'; }
}

/** Is dir the top of its git work tree (not a subfolder of a larger repository)? */
function isRepoRoot(dir) {
  const info = gitInfo(dir);
  if (!info) return false;
  const real = (p) => { try { return (fs.realpathSync.native || fs.realpathSync)(p); } catch { return path.resolve(p); } };
  return real(info.top) === real(dir);
}

/** Pushes the WIP branch to the project's remote (the repository's hooks run). Resolves false when there is none or it fails. */
function pushWip(snap) {
  if (!snap?.remoteName) return Promise.resolve(false);
  return gitAsync(snap.top, ['push', snap.remoteName, `refs/heads/${snap.wip}:refs/heads/${snap.wip}`]);
}
/** Deletes the pushed WIP branch from the remote again (after the receiver applied it). Best effort. */
function deleteRemoteWip(snap) {
  if (!snap?.remoteName || !snap.wip) return Promise.resolve(false);
  return gitAsync(snap.top, ['push', snap.remoteName, '--delete', `refs/heads/${snap.wip}`]);
}

/**
 * How the code travels: a bundle over the link whenever it fits maxBundle (nothing is pushed); else, only after
 * confirmPush(remote URL without credentials) says yes, a push of the WIP branch to the project's remote.
 * @param {any} snap @param {string} tmpDir @param {{ confirmPush: (url: string) => Promise<boolean> | boolean, maxBundle?: number }} o
 * @returns {Promise<{ mode: 'bundle' | 'remote', bundle: Buffer | null } | { reason: string }>}
 */
async function prepareCode(snap, tmpDir, { confirmPush, maxBundle = C.MAX_BUNDLE }) {
  const bundle = createBundle(snap, tmpDir, maxBundle);
  if (bundle) return { mode: 'bundle', bundle };
  if (!snap.remoteName || !snap.remote) return { reason: 'too-large' };
  if (!(await confirmPush(safeRemote(snap.remote)))) return { reason: 'push-declined' };
  if (!(await pushWip(snap))) return { reason: 'push-failed' };
  return { mode: 'remote', bundle: null };
}

/** The WIP branch (with its history) as a git bundle file's bytes; null when larger than maxBundle. */
function createBundle(snap, tmpDir, maxBundle = C.MAX_BUNDLE) {
  const file = path.join(tmpDir, `handoff-${crypto.randomBytes(6).toString('hex')}.bundle`);
  try {
    git(snap.top, ['bundle', 'create', file, `refs/heads/${snap.wip}`]);
    if (fs.statSync(file).size > maxBundle) return null;
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(file, { force: true });
  }
}


// --- v2 code transfer (cap 'ho2'): remote + delta bundle, or a full bundle streamed from a file

/**
 * Does the project's remote already have history the snapshot is based on, as far as the remote-tracking refs know?
 * (No network and no push: this is what the last fetch or push recorded.)
 */
function remoteHasBase(snap) {
  if (!snap?.remoteName || !snap.remote || !snap.base) return false;
  // a remote-tracking ref that is an ancestor of (or equal to) the base: the delta bundle then has a prerequisite the remote can supply
  const out = tryGit(snap.top, ['for-each-ref', '--merged', snap.base, '--format=%(refname)', `refs/remotes/${snap.remoteName}/`]);
  return (out || '').split('\n').some((r) => r && !r.endsWith('/HEAD'));
}

/**
 * Writes the WIP branch as a git bundle file. `delta` leaves out every commit the remote-tracking refs already have,
 * so only unpushed commits and the work-in-progress commit remain. Returns { file, size, sha } or null when larger than maxBundle.
 */
async function createBundleFile(snap, tmpDir, { delta = false, maxBundle = C.MAX_BUNDLE_V2 } = {}) {
  const file = path.join(tmpDir, `handoff-${crypto.randomBytes(6).toString('hex')}.bundle`);
  try {
    const args = ['bundle', 'create', file, `refs/heads/${snap.wip}`];
    if (delta) args.push('--not', `--remotes=${snap.remoteName}`);
    git(snap.top, args, { timeout: 30 * 60 * 1000 });
    if (fs.statSync(file).size > maxBundle) { fs.rmSync(file, { force: true }); return null; }
    return await S.fileSource(file);
  } catch (e) { fs.rmSync(file, { force: true }); throw e; }
}

/**
 * How the code travels to a peer that has 'ho2': when the base commit is on the remote, only a delta bundle (unpushed
 * commits + the WIP commit) goes over the link and the receiver fetches the rest from the remote; otherwise (or with
 * forceFull) the whole WIP branch is streamed as a bundle. Nothing is ever pushed.
 * @returns {Promise<{ mode: 'delta' | 'bundle', bundle: { file: string, size: number, sha: string } } | { reason: string }>}
 */
async function prepareCodeV2(snap, tmpDir, { forceFull = false, maxBundle = C.MAX_BUNDLE_V2 } = {}) {
  const delta = !forceFull && remoteHasBase(snap);
  const bundle = await createBundleFile(snap, tmpDir, { delta, maxBundle });
  return bundle ? { mode: delta ? 'delta' : 'bundle', bundle } : { reason: 'too-large' };
}

/** Is the folder the same repository as the offer's (same remote URL or same root commit)? */
function sameRepo(dir, g) {
  const info = gitInfo(dir);
  if (!info) return false;
  return Boolean((g.remote && info.remote && safeRemote(info.remote) === g.remote) || (g.root && info.root === g.root));
}
const isEmptyDir = (dir) => { try { return fs.readdirSync(dir).length === 0; } catch { return !fs.existsSync(dir); } };

/** The folder the receiver uses without asking: the sender's path when it is free or the same repository. */
function defaultTarget(offer) {
  const free = isEmptyDir(offer.dir) && fs.existsSync(path.dirname(offer.dir));   // another home layout: ask
  return free || sameRepo(offer.dir, offer.git) ? offer.dir : null;
}

/** Name of the remote whose (credential-stripped) URL equals `url`, or null. It may carry the receiver's own auth. */
function remoteNamed(dir, url) {
  for (const name of (tryGit(dir, ['remote']) || '').split('\n').filter(Boolean)) {
    const u = tryGit(dir, ['remote', 'get-url', name]);
    if (u && safeRemote(u.trim()) === url) return name;
  }
  return null;
}

/** Gets the WIP branch into dir: a missing or empty folder is initialised first (with the remote as origin). */
async function receiveCode(dir, g, bundleFile) {
  const created = { dir: false, init: false, remote: false };
  if (!gitInfo(dir)) {
    if (!isEmptyDir(dir)) throw new Error('not-empty');
    created.dir = !fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, ['init', '-q']);
    created.init = true;
    if (g.remote) { git(dir, ['remote', 'add', 'origin', g.remote]); created.remote = true; }
  }
  const ref = `refs/heads/${g.wip}:refs/heads/${g.wip}`;
  const REMOTE_REFS = '+refs/heads/*:refs/remotes/agent-office-remote/*';
  if (g.mode === 'delta') {
    // the commits the sender's remote has come from that remote; the bundle carries the rest (its prerequisites are checked by `bundle verify`)
    try {
      if (!g.remote || !bundleFile) throw new Error('remote-fetch-failed');
      const existing = remoteNamed(dir, g.remote);
      const ok = (existing && await gitAsync(dir, ['fetch', '-q', existing, REMOTE_REFS], 3600000))
        || await gitAsync(dir, ['fetch', '-q', g.remote, REMOTE_REFS], 3600000);
      if (!ok) throw new Error('remote-fetch-failed');
      try { git(dir, ['bundle', 'verify', '-q', bundleFile]); } catch { throw new Error('remote-fetch-failed'); }
      git(dir, ['fetch', '-q', bundleFile, ref]);
    } catch (e) {
      // undo what this failed attempt created so the sender's full-bundle retry starts clean
      for (const r of (tryGit(dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes/agent-office-remote/']) || '').split('\n').filter(Boolean)) tryGit(dir, ['update-ref', '-d', r]);
      if (created.init) {
        fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
        if (created.dir) { try { fs.rmdirSync(dir); } catch { /* not empty */ } }
      } else if (created.remote) tryGit(dir, ['remote', 'remove', 'origin']);
      throw e;
    }
    return;
  }
  if (bundleFile) {
    git(dir, ['bundle', 'verify', '-q', bundleFile]);
    git(dir, ['fetch', '-q', bundleFile, ref]);
  } else if (!(await gitAsync(dir, ['fetch', '-q', g.remote, ref]))) throw new Error('fetch-failed');
}

/**
 * Puts the WIP into the working tree when that is safe: a fresh folder gets the sender's branch at its base commit
 * with the WIP as uncommitted changes; a clean folder on the same commit gets the WIP as uncommitted changes;
 * anything else keeps only the branch.
 * @returns {'restored' | 'branch-only'}
 */
function restoreWip(dir, g) {
  const info = gitInfo(dir);
  if (!info) return 'branch-only';
  if (!info.head) {
    if (!g.base) { git(dir, ['checkout', '-q', g.wip]); return 'restored'; }
    git(dir, g.branch ? ['checkout', '-q', '-B', g.branch, g.base] : ['checkout', '-q', '--detach', g.base]);
  } else if (info.dirty || info.head !== g.base) return 'branch-only';
  git(dir, ['read-tree', '-u', '--reset', g.wip]);   // index and files = the WIP tree
  git(dir, ['reset', '-q']);                          // index back to HEAD: the WIP stays as uncommitted changes
  return 'restored';
}

// --- session data

/** A relative path that stays inside its base folder: no absolute path, no `..`, no backslash or NUL. */
function safeRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 300 || /[\\\0]/.test(rel) || path.posix.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return false;
  return rel.split('/').every((s) => s && s !== '.' && s !== '..');
}
/** base/rel when it is inside base, else null. */
function inside(base, rel) {
  if (!safeRel(rel)) return null;
  const b = path.resolve(base);
  const p = path.resolve(b, ...rel.split('/'));
  return p.startsWith(b + path.sep) ? p : null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Text with every occurrence of the folder `from` (as a whole path, plain or JSON-escaped) replaced by `to`. */
function rewritePaths(text, from, to) {
  if (!from || from === to) return text;
  const pairs = new Map([[from, to], [JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1)]]);
  let out = text;
  for (const [a, b] of pairs) out = out.replace(new RegExp(`${escapeRe(a)}(?=$|[\\\\/"'\\s:,;)\\]}])`, 'gm'), () => b);
  return out;
}

/** Regular files under dir (no links), as posix relative paths. */
function walk(dir, rel = '', out = [], depth = 6) {
  let names = [];
  try { names = fs.readdirSync(path.join(dir, rel)); } catch { return out; }
  for (const n of names) {
    const r = rel ? `${rel}/${n}` : n;
    const st = fs.lstatSync(path.join(dir, r));
    if (st.isDirectory() && depth > 0) walk(dir, r, out, depth - 1);
    else if (st.isFile()) out.push(r);
  }
  return out;
}

const SETTINGS = ['manager', 'bossModel', 'agentModel', 'contextCap', 'savings', 'engine', 'skillPacks']; // skillPacks: { [id]: boolean } only (v3.45)
/** The project's Agent Office settings that travel (no account, no credentials); each value small and plain. */
function cleanSettings(s) {
  const out = {};
  for (const k of SETTINGS) {
    const v = s?.[k];
    if (v == null || typeof v === 'function') continue;
    const json = JSON.stringify(v);
    if (json && json.length <= 2000) out[k] = JSON.parse(json);
  }
  return out;
}

// Keys a handover may never carry in or out: permission and approval switches stay local to each machine.
const PERMISSION_KEYS = ['skipPermissions', 'autoApprove', 'autoDevelop', 'delegates', 'mailMcp', 'staffOwner'];
/** The settings of a received project that may be merged onto the local one: the whitelist, never a permission key. */
function adoptSettings(s) {
  const out = cleanSettings(s);
  for (const k of PERMISSION_KEYS) delete out[k];
  return out;
}

const validSid = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(s);

/**
 * The project's session data as one buffer: transcripts (and their <session>/ folders) of the given sessions, the
 * memory folder, the facts file and the settings.
 * @param {{ root: string, dir: string, sessionIds: string[], memoryDir?: string | null, factsFile?: string | null, settings?: any }} o
 */
function packSession(o) {
  const files = [];
  let size = 0;
  const add = (area, rel, file) => {
    if (files.length >= MAX_FILES) return;
    const data = fs.readFileSync(file);
    size += data.length;
    if (size > C.MAX_PACK) throw new Error('too-large');
    files.push({ area, rel, data: data.toString('base64') });
  };
  const sessionIds = (o.sessionIds || []).filter(validSid);
  const proj = path.join(o.root, 'projects', slugOf(o.dir));
  for (const sid of sessionIds) {
    const f = path.join(proj, `${sid}.jsonl`);
    if (fs.existsSync(f)) add('projects', `${sid}.jsonl`, f);
    for (const r of walk(path.join(proj, sid))) add('projects', `${sid}/${r}`, path.join(proj, sid, r));
  }
  if (o.memoryDir) for (const r of walk(o.memoryDir)) add('memory', r, path.join(o.memoryDir, r));
  if (o.factsFile && fs.existsSync(o.factsFile)) add('facts', 'facts.md', o.factsFile);
  const present = sessionIds.filter((sid) => files.some((f) => f.rel === `${sid}.jsonl`));
  return Buffer.from(JSON.stringify({ v: 1, dir: o.dir, settings: cleanSettings(o.settings), sessionIds: present, files }));
}

/** A received pack checked field by field; null when anything is off (one bad path rejects all of it). */
function parsePack(buf) {
  let p;
  try { p = JSON.parse(buf.toString('utf8')); } catch { return null; }
  if (!p || p.v !== 1 || typeof p.dir !== 'string' || !Array.isArray(p.files) || p.files.length > MAX_FILES || !Array.isArray(p.sessionIds)) return null;
  if (!p.sessionIds.every(validSid) || p.sessionIds.length > 50) return null;
  for (const f of p.files) {
    if (!f || !AREAS.includes(f.area) || !safeRel(f.rel) || typeof f.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)) return null;
    if (f.area === 'facts' && f.rel !== 'facts.md') return null;
  }
  return { dir: p.dir, settings: cleanSettings(p.settings), sessionIds: p.sessionIds, files: p.files };
}

/**
 * Writes a parsed pack under the receiving account: transcripts to <root>/projects/<slug of the new folder>/,
 * memory to memoryDir, the facts file to factsFile; old folder → new folder inside text files. A file already there
 * is kept unless the incoming one continues it (starts with its content); a transcript gets the missing lines.
 * @param {{ files: any[] }} pack @param {{ from: string, to: string, root: string, memoryDir: string, factsFile: string }} o
 */
function writeSession(pack, o) {
  const bases = { projects: path.join(o.root, 'projects', slugOf(o.to)), memory: o.memoryDir };
  const out = { written: 0, kept: 0 };
  for (const f of pack.files) {
    const target = f.area === 'facts' ? o.factsFile : inside(bases[f.area], f.rel);
    if (!target) throw new Error('bad-path');
    let data = Buffer.from(f.data, 'base64');
    if (TEXT.test(f.rel)) data = Buffer.from(rewritePaths(data.toString('utf8'), o.from, o.to));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let old = null;
    try { old = fs.readFileSync(target); } catch { /* new file */ }
    if (!old || data.subarray(0, old.length).equals(old)) { fs.writeFileSync(target, data); out.written++; continue; }
    if (f.rel.endsWith('.jsonl')) {
      const have = new Set(old.toString('utf8').split('\n'));
      const add = data.toString('utf8').split('\n').filter((l) => l && !have.has(l));
      if (add.length) fs.appendFileSync(target, `${old.toString('utf8').endsWith('\n') ? '' : '\n'}${add.join('\n')}\n`);
      out.written++;
    } else out.kept++;
  }
  return out;
}


// --- session data v2: a gzip record file, per-file memory only

/** The session pack as a gzip file (see handoff-stream.js). Same selection as packSession; no size cap, nothing held in memory. */
async function packSessionFile(o, outFile) {
  const entries = [];
  const sessionIds = (o.sessionIds || []).filter(validSid);
  const add = (area, rel, file) => {
    if (entries.length >= MAX_FILES) return;
    entries.push({ header: { k: 'file', area, rel, size: fs.statSync(file).size }, file });
  };
  const proj = path.join(o.root, 'projects', slugOf(o.dir));
  for (const sid of sessionIds) {
    const f = path.join(proj, `${sid}.jsonl`);
    if (fs.existsSync(f)) add('projects', `${sid}.jsonl`, f);
    for (const r of walk(path.join(proj, sid))) add('projects', `${sid}/${r}`, path.join(proj, sid, r));
  }
  if (o.memoryDir) for (const r of walk(o.memoryDir)) add('memory', r, path.join(o.memoryDir, r));
  if (o.factsFile && fs.existsSync(o.factsFile)) add('facts', 'facts.md', o.factsFile);
  const present = sessionIds.filter((sid) => entries.some((e) => e.header.rel === `${sid}.jsonl`));
  await S.writeRecords(outFile, [{ header: { k: 'meta', v: 2, size: 0, dir: o.dir, settings: cleanSettings(o.settings), sessionIds: present, files: entries.length } }, ...entries]);
  return { files: entries.length, bytes: entries.reduce((n, e) => n + e.header.size, 0) };
}

/** Checks a v2 pack file (every header, no bodies kept). Returns { dir, settings, sessionIds } or null when anything is off. */
async function inspectPackFile(file) {
  let meta = null;
  let n = 0;
  try {
    await S.readRecords(file, async (h) => {
      if (n === 0) {
        if (h.k !== 'meta' || h.v !== 2 || typeof h.dir !== 'string' || !Array.isArray(h.sessionIds) || !h.sessionIds.every(validSid) || h.sessionIds.length > 50) throw new Error('bad-pack');
        meta = { dir: h.dir, settings: cleanSettings(h.settings), sessionIds: h.sessionIds };
      } else if (h.k !== 'file' || !AREAS.includes(h.area) || !safeRel(h.rel) || !Number.isInteger(h.size) || h.size < 0 || (h.area === 'facts' && h.rel !== 'facts.md') || n > MAX_FILES) throw new Error('bad-pack');
      n++;
    });
  } catch { return null; }
  return meta;
}

/** Rewrites folder paths in a text file line by line (bounded memory) into dest. */
async function rewriteFile(src, dest, from, to) {
  const out = new S.FileOut(dest);
  const rl = readline.createInterface({ input: fs.createReadStream(src), crlfDelay: Infinity });
  try {
    for await (const line of rl) await out.write(`${rewritePaths(line, from, to)}\n`);
    await out.end();
  } catch (e) { out.abort(); throw e; } finally { rl.close(); }
}

/** True when `prefix` is a byte prefix of `whole` (streamed, 1 MB at a time). */
function isPrefixFile(prefix, whole) {
  const size = fs.statSync(prefix).size;
  if (size > fs.statSync(whole).size) return false;
  const fa = fs.openSync(prefix, 'r');
  const fb = fs.openSync(whole, 'r');
  const a = Buffer.alloc(1 << 20);
  const b = Buffer.alloc(1 << 20);
  try {
    for (let pos = 0; pos < size;) {
      const n = fs.readSync(fa, a, 0, a.length, pos);
      if (n <= 0 || fs.readSync(fb, b, 0, n, pos) !== n || !a.subarray(0, n).equals(b.subarray(0, n))) return false;
      pos += n;
    }
    return true;
  } finally { fs.closeSync(fa); fs.closeSync(fb); }
}

/** Appends src from byte `from` to the end onto dest (bounded memory). A failed append leaves dest as it was written so far. */
async function appendTail(src, dest, from) {
  const out = new S.FileOut(dest, { flags: 'a' });
  try {
    for await (const chunk of fs.createReadStream(src, { start: from })) await out.write(chunk);
    await out.end();
  } catch (e) { out.abort(true); throw e; }
}

/** Appends the lines of `src` that `target` does not have (line digests only, one per line of target). */
async function appendMissingLines(src, target) {
  const dig = (l) => crypto.createHash('sha1').update(l).digest('base64');
  const have = new Set();
  let lastNl = true;
  const rd = readline.createInterface({ input: fs.createReadStream(target), crlfDelay: Infinity });
  for await (const l of rd) have.add(dig(l));
  const size = fs.statSync(target).size;
  if (size) { const fd = fs.openSync(target, 'r'); const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1); fs.closeSync(fd); lastNl = b[0] === 10; }
  const out = new S.FileOut(target, { flags: 'a' });
  try {
    let first = true;
    for await (const l of readline.createInterface({ input: fs.createReadStream(src), crlfDelay: Infinity })) {
      if (!l || have.has(dig(l))) continue;
      await out.write(`${first && !lastNl ? '\n' : ''}${l}\n`);
      first = false;
    }
    await out.end();
  } catch (e) { out.abort(true); throw e; }
}

/**
 * Writes a v2 pack under the receiving account (same rules as writeSession: an existing file is kept unless the
 * incoming one continues it; a transcript gets the missing lines). Files over inMemoryMax are streamed (bounded
 * memory); when the target already exists, the missing tail is appended if the target is a prefix of the incoming file.
 */
async function writeSessionFile(file, o, { inMemoryMax = 64 * 1024 * 1024 } = {}) {
  const bases = { projects: path.join(o.root, 'projects', slugOf(o.to)), memory: o.memoryDir };
  const out = { written: 0, kept: 0 };
  await S.readRecords(file, async (h, readBody) => {
    if (h.k !== 'file') return;
    const target = h.area === 'facts' ? o.factsFile : inside(bases[h.area], h.rel);
    if (!target) throw new Error('bad-path');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (h.size > inMemoryMax) {
      const tmp = `${target}.ao-incoming`;
      const tmp2 = `${target}.ao-rewritten`;
      try {
        await readBody(tmp);
        let src = tmp;
        if (TEXT.test(h.rel)) { await rewriteFile(tmp, tmp2, o.from, o.to); src = tmp2; }
        if (!fs.existsSync(target)) { fs.renameSync(src, target); out.written++; return; }
        if (isPrefixFile(target, src)) { await appendTail(src, target, fs.statSync(target).size); out.written++; return; }
        if (h.rel.endsWith('.jsonl')) { await appendMissingLines(src, target); out.written++; return; }
        out.kept++;
      } finally { fs.rmSync(tmp, { force: true }); fs.rmSync(tmp2, { force: true }); }
      return;
    }
    let data = await readBody(null);
    if (TEXT.test(h.rel)) data = Buffer.from(rewritePaths(data.toString('utf8'), o.from, o.to));
    let old = null;
    try { old = fs.readFileSync(target); } catch { /* new file */ }
    if (!old || data.subarray(0, old.length).equals(old)) { fs.writeFileSync(target, data); out.written++; return; }
    if (h.rel.endsWith('.jsonl')) {
      const have = new Set(old.toString('utf8').split('\n'));
      const add = data.toString('utf8').split('\n').filter((l) => l && !have.has(l));
      if (add.length) fs.appendFileSync(target, `${old.toString('utf8').endsWith('\n') ? '' : '\n'}${add.join('\n')}\n`);
      out.written++;
    } else out.kept++;
  });
  return out;
}

/**
 * Why this project cannot be handed off now, or null. Claude Code projects only, the top folder of a git repository
 * (a subfolder of a larger repository is refused), no busy tab, the device online.
 * MCP servers added in Agent Office (v3.44) never refuse it: their tokens stay here (names may be mentioned).
 * @param {{ engine?: string, busy?: boolean, git?: boolean, subfolder?: boolean, online?: boolean }} o
 */
function refusal(o) {
  if (o.online === false) return 'offline';
  if (o.engine !== 'claude') return 'engine';
  if (!o.git) return 'not-git';
  if (o.subfolder) return 'subfolder';
  if (o.busy) return 'busy';
  return null;
}

module.exports = { ignoredFiles,
  BRANCH_PREFIX, git, gitInfo, safeRemote, sha256, slugOf, snapshotWip, changedSince, isRepoRoot, pushWip, deleteRemoteWip, prepareCode, createBundle, remoteHasBase, createBundleFile, prepareCodeV2, packSessionFile, inspectPackFile, writeSessionFile, sameRepo, defaultTarget,
  receiveCode, restoreWip, safeRel, inside, rewritePaths, cleanSettings, adoptSettings, PERMISSION_KEYS, packSession, parsePack, writeSession, refusal,
};
