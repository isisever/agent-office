// First-run dependency detection and install plan: node --test test/deps.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/deps.js');

const fakeExec = (table) => async (file, args) => {
  const key = [file, ...args].join(' ');
  const hit = Object.entries(table).find(([k]) => key.includes(k));
  return hit ? { code: hit[1].code ?? 0, stdout: hit[1].stdout ?? '' } : { code: 1, stdout: '' };
};

test('detect macOS: everything present', async () => {
  const exec = fakeExec({
    'xcode-select -p': { stdout: '/Library/Developer/CommandLineTools\n' },
    'command -v git': { stdout: '/usr/bin/git\n' }, 'command -v claude': { stdout: '/Users/x/.local/bin/claude\n' },
    '/usr/bin/git --version': { stdout: 'git version 2.50.0\n' }, '/Users/x/.local/bin/claude --version': { stdout: '2.1.0 (Claude Code)\n' },
  });
  const r = await D.detect('darwin', exec, { env: { HOME: '/Users/x' }, exists: () => false });
  assert.deepEqual(r.map((x) => [x.id, x.found]), [['git', true], ['claude', true]]);
  assert.equal(r[0].version, 'git version 2.50.0');
  assert.deepEqual(D.missingTools(r), []);
});

test('detect macOS: no Command Line Tools means git is missing (never runs the /usr/bin/git stub)', async () => {
  const calls = [];
  const exec = async (f, a) => { calls.push([f, ...a].join(' ')); return { code: 1, stdout: '' }; };
  const r = await D.detect('darwin', exec, { env: { HOME: '/h' }, exists: () => false });
  assert.deepEqual(D.missingTools(r), ['git', 'claude']);
  assert.ok(!calls.some((c) => c.includes('git --version')));
});

test('detect macOS: claude found in ~/.local/bin although the login shell PATH lacks it', async () => {
  const exec = fakeExec({ 'xcode-select -p': {}, 'command -v git': { stdout: '/usr/bin/git' } });
  const r = await D.detect('darwin', exec, { env: { HOME: '/h' }, exists: (f) => f === '/h/.local/bin/claude' });
  assert.equal(r.find((x) => x.id === 'claude').found, true);
});

test('detect Windows: git without Git Bash folds into a git install', async () => {
  const exec = fakeExec({ 'where.exe git': { stdout: 'C:\\Git\\cmd\\git.exe\r\n' }, 'git.exe --version': { stdout: 'git version 2.50\r\n' } });
  const r = await D.detect('win32', exec, { env: {}, findGitBash: () => null, findClaude: () => 'C:\\u\\.local\\bin\\claude.exe' });
  assert.deepEqual(r.map((x) => [x.id, x.found]), [['git', true], ['gitbash', false], ['claude', true]]);
  assert.deepEqual(D.missingTools(r), ['git']);
});

test('installPlan macOS: git before claude; brew when present, else xcode-select with a wait', () => {
  const noBrew = D.installPlan('darwin', ['claude', 'git'], { hasBrew: false });
  assert.deepEqual(noBrew.map((s) => s.tool), ['git', 'claude']);
  assert.equal(noBrew[0].file, '/usr/bin/xcode-select');
  assert.equal(noBrew[0].waitFor, 'git');
  assert.match(noBrew[1].args.join(' '), /curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash/);
  const brew = D.installPlan('darwin', ['git'], { hasBrew: true });
  assert.deepEqual([brew[0].file, ...brew[0].args], ['brew', 'install', 'git']);
});

test('installPlan Windows: winget for git, PowerShell installer for claude, download page without winget', () => {
  const p = D.installPlan('win32', ['claude', 'git'], { hasWinget: true });
  assert.deepEqual(p[0].args, ['install', '--id', 'Git.Git', '-e', '--scope', 'user', '--silent', '--accept-package-agreements', '--accept-source-agreements']);
  assert.deepEqual(p[1].args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex']);
  const nw = D.installPlan('win32', ['git'], { hasWinget: false });
  assert.equal(nw[0].kind, 'open');
  assert.match(nw[0].url, /git-scm\.com/);
  assert.deepEqual(D.installPlan('win32', [], {}), []);
});

test('runPlan: success, failure of one tool does not stop the next, manual steps open a page', async () => {
  const events = [];
  const present = new Set(['claude']);
  const io = {
    spawn: async (file) => { if (file === 'winget') return 1; present.add('claude'); return 0; },
    redetect: async () => ['git', 'claude'].map((id) => ({ id, found: present.has(id) })),
    sleep: async () => {}, onEvent: (e) => events.push(e), openUrl: (u) => events.push({ opened: u }),
  };
  const steps = D.installPlan('win32', ['git', 'claude'], { hasWinget: true });
  const r = await D.runPlan(steps, io);
  assert.deepEqual(r.results, { git: 'failed', claude: 'done' });
  assert.equal(r.ok, false);
  const m = await D.runPlan(D.installPlan('win32', ['git'], {}), io);
  assert.deepEqual(m.results, { git: 'manual' });
  assert.ok(events.some((e) => e.opened));
});

test('runPlan: the xcode-select GUI step waits until git shows up', async () => {
  let polls = 0;
  const io = {
    spawn: async () => 0,
    redetect: async () => [{ id: 'git', found: ++polls > 3 }],
    sleep: async () => {}, onEvent: () => {},
  };
  const r = await D.runPlan(D.installPlan('darwin', ['git'], {}), io);
  assert.equal(r.results.git, 'done');
  assert.ok(polls > 3);
});

test('winget "already installed" exit codes count as success', () => {
  assert.equal(D.stepOk({ file: 'winget' }, 0x8A150010 | 0), true);
  assert.equal(D.stepOk({ file: 'winget' }, 5), false);
  assert.equal(D.stepOk({ file: 'powershell' }, 0x8A150010 | 0), false);
});

test('PATH refresh: reads Machine + User through PowerShell (UTF-8), merges without duplicates', async () => {
  const seen = [];
  const exec = async (f, a) => { seen.push([f, ...a].join(' ')); return { code: 0, stdout: 'C:\\Git\\cmd;C:\\Win\r\n---AO-PATH---\r\nC:\\Users\\Şavaş\\.local\\bin;c:\\git\\CMD\r\n' }; };
  const env = await D.refreshWindowsPath({ Path: 'C:\\Win;C:\\old' }, exec);
  assert.match(seen[0], /^powershell -NoProfile .*GetEnvironmentVariable\('Path','Machine'\)/);
  assert.match(seen[0], /OutputEncoding=\[Text\.Encoding\]::UTF8/);
  assert.equal(env.Path, 'C:\\Git\\cmd;C:\\Win;C:\\Users\\Şavaş\\.local\\bin;C:\\old');
  assert.deepEqual(D.parsePsPaths('\uFEFFa;b\n---AO-PATH---\nc'), { machine: 'a;b', user: 'c' });
  const same = await D.refreshWindowsPath({ PATH: 'x' }, async () => ({ code: 1, stdout: '' }));
  assert.equal(same.PATH, 'x');
});

test('detect macOS: login + interactive shell (rc PATH applies), rc noise ignored, known install folders checked', async () => {
  const calls = [];
  const exec = async (f, a) => { calls.push([f, ...a].join(' ')); return a.join(' ').includes('command -v claude') ? { code: 0, stdout: 'welcome banner\n/Users/x/.nvm/bin/claude\n' } : { code: 0, stdout: '/usr/bin/git\n' }; };
  const r = await D.detect('darwin', exec, { env: { HOME: '/Users/x' }, exists: () => false });
  assert.ok(calls.some((c) => /-l -i -c command -v claude/.test(c)));
  assert.equal(r.find((x) => x.id === 'claude').path, '/Users/x/.nvm/bin/claude');
  const r2 = await D.detect('darwin', async () => ({ code: 1, stdout: '' }), { env: { HOME: '/h' }, exists: (f) => f === '/h/.npm-global/bin/claude' || f === '/opt/homebrew/bin/claude' });
  assert.equal(r2.find((x) => x.id === 'claude').found, true);
});

test('state: depsAttempt is restored only when well formed; a failed attempt turns auto-install off', () => {
  assert.deepEqual(D.normalizeAttempt({ at: 5, ok: false, junk: 1 }), { at: 5, ok: false });
  assert.equal(D.normalizeAttempt({ at: 'x', ok: true }), null);
  assert.equal(D.normalizeAttempt(undefined), null);
  assert.equal(D.autoInstall(null), true);
  assert.equal(D.autoInstall({ at: 1, ok: true }), true);
  assert.equal(D.autoInstall(D.normalizeAttempt({ at: 1, ok: false })), false);
});

test('winget: per-user scope first, machine scope as fallback', async () => {
  const [step] = D.installPlan('win32', ['git'], { hasWinget: true });
  assert.ok(step.args.includes('user') && step.fallbackArgs.includes('machine'));
  const tried = [];
  const io = { spawn: async (f, a) => { tried.push(a[a.indexOf('--scope') + 1]); return tried.length === 1 ? 1 : 0; }, redetect: async () => [{ id: 'git', found: true }], sleep: async () => {}, onEvent: () => {} };
  const r = await D.runPlan([step], io);
  assert.deepEqual(tried, ['user', 'machine']);
  assert.equal(r.results.git, 'done');
});

test('a declined permission prompt is reported as declined, not plain failed', async () => {
  const events = [];
  const io = { spawn: async () => 1223, redetect: async () => [{ id: 'claude', found: false }], sleep: async () => {}, onEvent: (e) => events.push(e) };
  const r = await D.runPlan(D.installPlan('win32', ['claude'], {}), io);
  assert.equal(r.results.claude, 'failed');
  assert.equal(events.at(-1).status, 'declined');
});

test('an installer that hangs is killed after the timeout and the run ends', async () => {
  let killed = 0;
  const events = [];
  const io = { spawn: () => new Promise(() => {}), kill: () => { killed++; }, timeoutMs: 20, redetect: async () => [{ id: 'claude', found: false }], sleep: async () => {}, onEvent: (e) => events.push(e) };
  const r = await D.runPlan(D.installPlan('win32', ['claude'], {}), io);
  assert.equal(killed, 1);
  assert.equal(r.results.claude, 'failed');
  assert.equal(events.at(-1).status, 'timeout');
});
