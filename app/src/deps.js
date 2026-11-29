'use strict';
// First-run dependency check and installer plan (pure logic; every side effect is injected so it is unit-tested).
// What Agent Office really needs: the `claude` CLI, `git` (desks, handoff, transfer) and, on Windows, Git Bash
// (bash.exe, which runs the ao-delegate sh launcher and Claude Code's status line; it ships with Git for Windows).
// Node/npm is NOT needed by the app itself (MCP servers are the user's own), so it is never installed here.
const path = require('node:path');

const TOOLS = ['git', 'claude'];                 // install order: git first (Claude Code on Windows wants Git Bash)
const WINGET_COMMON = ['--silent', '--accept-package-agreements', '--accept-source-agreements'];
const URLS = {
  git: { darwin: 'https://git-scm.com/download/mac', win32: 'https://git-scm.com/download/win' },
  claude: 'https://code.claude.com/docs/en/setup',
  winget: 'https://aka.ms/getwinget',
};

const firstLine = (s) => String(s || '').split(/\r?\n/).find((l) => l.trim())?.trim() || '';

/**
 * Which needed tools are present. `exec(file, args)` → Promise<{ code, stdout }> (never rejects).
 * `ctx`: { env, exists(file), findClaude?(env, exists) and findGitBash?(env, exists) (src/platform.js, Windows),
 *          shellFile? (macOS login shell, default /bin/zsh) }.
 * @returns {Promise<{ id: string, found: boolean, version: string, path: string }[]>}
 */
async function detect(platform, exec, ctx = {}) {
  const env = ctx.env || {};
  const exists = ctx.exists || (() => false);
  const out = [];
  const entry = (id, found, version = '', p = '') => out.push({ id, found: Boolean(found), version: found ? version : '', path: found ? p : '' });
  const ver = async (file, args = ['--version']) => firstLine((await exec(file, args)).stdout);
  if (platform === 'win32') {
    const git = (await exec('where.exe', ['git'])).stdout.split(/\r?\n/).find((l) => l.trim());
    const bash = ctx.findGitBash ? ctx.findGitBash(env, exists) : null;
    entry('git', git, git ? await ver(git.trim()) : '', git?.trim());
    entry('gitbash', bash, '', bash || '');
    const claude = ctx.findClaude ? ctx.findClaude(env, exists) : null;
    entry('claude', claude, claude ? await ver(claude) : '', claude || '');
    return out;
  }
  const sh = ctx.shellFile || '/bin/zsh';
  // -l -i like the app's own claude runs: .zshrc/.bashrc PATH edits (nvm, npm-global) apply; rc noise is skipped by taking the last path line
  const which = async (name) => (await exec(sh, ['-l', '-i', '-c', `command -v ${name}`])).stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('/')).pop() || '';
  // macOS: /usr/bin/git is a stub that opens Apple's installer when the Command Line Tools are missing, so ask xcode-select first
  const clt = (await exec('/usr/bin/xcode-select', ['-p'])).code === 0;
  const brewGit = ['/opt/homebrew/bin/git', '/usr/local/bin/git'].find((f) => exists(f));
  const gitPath = brewGit || (clt ? await which('git') : '');
  entry('git', gitPath, gitPath ? await ver(gitPath) : '', gitPath);
  const home = env.HOME || '';
  const claudeKnown = [path.posix.join(home, '.local', 'bin', 'claude'), path.posix.join(home, '.claude', 'local', 'claude'), path.posix.join(home, '.npm-global', 'bin', 'claude'),
    '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].filter((f) => home || !f.startsWith('/claude'));
  const claudePath = (await which('claude')) || claudeKnown.find((f) => exists(f)) || '';
  entry('claude', claudePath, claudePath ? await ver(claudePath) : '', claudePath);
  return out;
}

/** The ids that must be installed: a missing Git Bash is fixed by Git for Windows, so it folds into 'git'. */
function missingTools(found) {
  const miss = new Set(found.filter((f) => !f.found).map((f) => f.id));
  if (miss.delete('gitbash')) miss.add('git');
  return TOOLS.filter((id) => miss.has(id));
}

/**
 * Ordered install steps for the missing tools. `opts`: { hasBrew, hasWinget }.
 * Step: { tool, kind: 'run' | 'open', label, file?, args?, url?, waitFor? } — 'run' starts a process, 'open' shows a download
 * page (no automatic route), waitFor: 'git' means the OS installer is a GUI that returns at once, so poll until it is there.
 */
function installPlan(platform, missing, opts = {}) {
  const steps = [];
  for (const tool of TOOLS.filter((id) => missing.includes(id))) {
    if (platform === 'win32') {
      if (tool === 'git') {
        steps.push(opts.hasWinget
          ? { tool, kind: 'run', label: 'winget install Git.Git', file: 'winget', args: ['install', '--id', 'Git.Git', '-e', '--scope', 'user', ...WINGET_COMMON],
            fallbackArgs: ['install', '--id', 'Git.Git', '-e', '--scope', 'machine', ...WINGET_COMMON] }   // per-user first: no UAC when the package allows it
          : { tool, kind: 'open', label: 'Git for Windows download', url: URLS.git.win32 });
      } else steps.push({ tool, kind: 'run', label: 'Claude Code installer', file: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'] });
    } else if (tool === 'git') {
      steps.push(opts.hasBrew
        ? { tool, kind: 'run', label: 'brew install git', file: 'brew', args: ['install', 'git'] }
        : { tool, kind: 'run', label: 'xcode-select --install', file: '/usr/bin/xcode-select', args: ['--install'], waitFor: 'git' });
    } else steps.push({ tool, kind: 'run', label: 'Claude Code installer', file: '/bin/bash', args: ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'] });
  }
  return steps;
}

/** A winget step that exits with "already installed / no upgrade" is fine; other non-zero codes are failures. */
const WINGET_OK = new Set([0, 0x8A15002B | 0, 0x8A150010 | 0]);   // 0x8A15002B: no applicable upgrade, 0x8A150010: already installed
const TIMEOUT_CODE = -2;
const DECLINED_CODES = new Set([1223, 0x80070643 | 0]);   // ERROR_CANCELLED (UAC or installer dialog declined), fatal install error
const stepOk = (step, code) => code === 0 || (step.file === 'winget' && WINGET_OK.has(code | 0));

/**
 * Runs the steps in order. `io`: { spawn(file, args, onData) → Promise<code>, redetect() → Promise<found[]>,
 * sleep(ms), onEvent(e), openUrl(url), pollMs?, pollMax? }. Events: { tool, status: 'running'|'waiting'|'done'|'failed'|'declined'|'timeout'|'manual', log?, step? }.
 * A failed step does not stop later, independent tools. → { ok, results: { [tool]: 'done'|'failed'|'manual' } }
 */
async function runPlan(steps, io) {
  const results = {};
  const ev = (tool, status, extra = {}) => io.onEvent?.({ tool, status, ...extra });
  const present = async (tool) => {
    const found = await io.redetect();
    return missingTools(found).indexOf(tool) === -1;
  };
  for (const step of steps) {
    ev(step.tool, 'running', { step: step.label });
    if (step.kind === 'open') { io.openUrl?.(step.url); results[step.tool] = 'manual'; ev(step.tool, 'manual', { url: step.url }); continue; }
    const onLog = (log) => ev(step.tool, 'running', { log });
    const attempt = async (args) => {
      let timer;
      const limit = new Promise((resolve) => { timer = setTimeout(() => { try { io.kill?.(); } catch { /* already gone */ } onLog('timeout'); resolve(TIMEOUT_CODE); }, io.timeoutMs ?? 10 * 60 * 1000); });
      try { return await Promise.race([io.spawn(step.file, args, onLog), limit]); } catch (e) { onLog(String(e?.message || e)); return -1; } finally { clearTimeout(timer); }
    };
    let code = await attempt(step.args);
    if (!stepOk(step, code) && code !== TIMEOUT_CODE && step.fallbackArgs) { onLog('retrying with machine scope'); code = await attempt(step.fallbackArgs); }
    if (stepOk(step, code) && step.waitFor) {
      ev(step.tool, 'waiting');
      for (let i = 0; i < (io.pollMax ?? 180); i++) {
        if (await present(step.waitFor)) { code = 0; break; }
        await io.sleep(io.pollMs ?? 5000);
        code = 1;
      }
    }
    const ok = stepOk(step, code) && await present(step.tool);
    results[step.tool] = ok ? 'done' : 'failed';
    ev(step.tool, ok ? 'done' : code === TIMEOUT_CODE ? 'timeout' : DECLINED_CODES.has(code | 0) ? 'declined' : 'failed', ok ? {} : { code });
  }
  return { ok: Object.values(results).every((r) => r === 'done'), results };
}

// ---- Windows PATH refresh: a freshly installed tool is on the registry PATH, not on this process's PATH.
// Read through PowerShell with UTF-8 output (reg.exe prints in the OEM code page, which garbles non-ASCII user folders);
// GetEnvironmentVariable also expands %VARS% from the registry values.
const PATH_SEPARATOR = '---AO-PATH---';
const PS_READ_PATH = ['-NoProfile', '-NonInteractive', '-Command',
  `[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('Path','Machine'); '${PATH_SEPARATOR}'; [Environment]::GetEnvironmentVariable('Path','User')`];

/** { machine, user } out of the PowerShell output above. */
function parsePsPaths(text) {
  const [machine = '', user = ''] = String(text || '').replace(/^\uFEFF/, '').split(PATH_SEPARATOR).map((x) => x.trim());
  return { machine, user };
}

const expandVars = (s, env) => s.replace(/%([^%]+)%/g, (all, name) => {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? all : env[key];
});

/** Machine + User PATH merged with the current one: registry entries first, then anything the process already had; no duplicates. */
function mergePath(current, machine, user, env = {}) {
  const seen = new Set();
  const out = [];
  for (const p of [machine, user, current].join(';').split(';')) {
    const e = expandVars(p.trim(), env);
    if (e && !seen.has(e.toLowerCase())) { seen.add(e.toLowerCase()); out.push(e); }
  }
  return out.join(';');
}

/** A copy of env with PATH refreshed from the registry (Windows). `exec(file, args)` → Promise<{ code, stdout }>. */
async function refreshWindowsPath(env, exec) {
  const { machine, user } = parsePsPaths((await exec('powershell', PS_READ_PATH)).stdout);
  if (!machine && !user) return { ...env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { ...env, [key]: mergePath(env[key] || '', machine, user, env) };
}

/** The saved attempt { at, ok } from state.json, or null when absent or malformed. */
function normalizeAttempt(x) {
  return x && typeof x === 'object' && Number.isFinite(x.at) && typeof x.ok === 'boolean' ? { at: x.at, ok: x.ok } : null;
}
/** Install by itself unless the last attempt failed (then the person presses Retry). */
const autoInstall = (attempt) => attempt?.ok !== false;

module.exports = { TOOLS, URLS, detect, missingTools, installPlan, runPlan, stepOk, parsePsPaths, PS_READ_PATH, mergePath, refreshWindowsPath, normalizeAttempt, autoInstall, TIMEOUT_CODE };
