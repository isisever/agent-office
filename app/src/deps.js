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
  const which = async (name) => firstLine((await exec(sh, ['-l', '-c', `command -v ${name}`])).stdout);
  // macOS: /usr/bin/git is a stub that opens Apple's installer when the Command Line Tools are missing, so ask xcode-select first
  const clt = (await exec('/usr/bin/xcode-select', ['-p'])).code === 0;
  const brewGit = ['/opt/homebrew/bin/git', '/usr/local/bin/git'].find((f) => exists(f));
  const gitPath = brewGit || (clt ? await which('git') : '');
  entry('git', gitPath, gitPath ? await ver(gitPath) : '', gitPath);
  const claudePath = (await which('claude')) || [path.join(env.HOME || '', '.local', 'bin', 'claude')].find((f) => env.HOME && exists(f)) || '';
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
          ? { tool, kind: 'run', label: 'winget install Git.Git', file: 'winget', args: ['install', '--id', 'Git.Git', '-e', ...WINGET_COMMON] }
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
const stepOk = (step, code) => code === 0 || (step.file === 'winget' && WINGET_OK.has(code | 0));

/**
 * Runs the steps in order. `io`: { spawn(file, args, onData) → Promise<code>, redetect() → Promise<found[]>,
 * sleep(ms), onEvent(e), openUrl(url), pollMs?, pollMax? }. Events: { tool, status: 'running'|'waiting'|'done'|'failed'|'manual', log?, step? }.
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
    let code;
    try { code = await io.spawn(step.file, step.args, (log) => ev(step.tool, 'running', { log })); } catch (e) { ev(step.tool, 'running', { log: String(e?.message || e) }); code = -1; }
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
    ev(step.tool, ok ? 'done' : 'failed', ok ? {} : { code });
  }
  return { ok: Object.values(results).every((r) => r === 'done'), results };
}

// ---- Windows PATH refresh: a freshly installed tool is on the registry PATH, not on this process's PATH.
const REG_KEYS = [
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
  'HKCU\\Environment',
];

/** The Path value out of `reg query <key> /v Path` output ('' when absent). */
function parseRegPath(text) {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(String(text || ''));
  return m ? m[1].trim() : '';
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
  const [machine, user] = await Promise.all(REG_KEYS.map(async (k) => parseRegPath((await exec('reg', ['query', k, '/v', 'Path'])).stdout)));
  if (!machine && !user) return { ...env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { ...env, [key]: mergePath(env[key] || '', machine, user, env) };
}

module.exports = { TOOLS, URLS, detect, missingTools, installPlan, runPlan, stepOk, parseRegPath, mergePath, refreshWindowsPath };
