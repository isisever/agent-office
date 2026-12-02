// Office Team member chat line (Phase 3a): node --test app/test/team-chat.test.cjs. Temp dirs only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TC = require('../src/team-chat.js');
const P = require('../src/projects.js');
const HQ = require('../src/hq.js');

const prompt = TC.memberChatPrompt({ name: 'Ada', role: 'Developer', allowedProjects: ['Alpha', 'Beta'] });
const argv = TC.buildMemberChatArgs({ mcpConfig: '/tmp/x/office.json', prompt, modelArgs: ['--model', 'sonnet'] });
const flag = (n) => argv.indexOf(n);

test('member chat argv is locked down', () => {
  for (const bad of ['--plugin-dir', '--settings', '--dangerously-skip-permissions', '--agents', '--add-dir']) assert.equal(flag(bad), -1, bad);
  assert.ok(!argv.some((a) => /skill|plugin/i.test(a) && a !== prompt), 'no skill or plugin argument');
  assert.ok(flag('--strict-mcp-config') >= 0);
  assert.equal(argv.filter((a) => a === '--mcp-config').length, 1);
  assert.equal(argv[flag('--mcp-config') + 1], '/tmp/x/office.json');
  assert.equal(argv[flag('--tools') + 1], '', 'built-in tools disabled');
  assert.equal(argv[flag('--setting-sources') + 1], '', 'no inherited setting sources');
  assert.equal(flag('--allowedTools'), -1, 'no team tools yet, nothing auto-allowed');
  assert.match(argv[flag('--disallowedTools') + 1], /mcp__agent-office__office_dispatch/);
});

test('only team_ tools can be auto-allowed', () => {
  const a = TC.buildMemberChatArgs({ mcpConfig: 'f', prompt: 'p', teamTools: ['team_ask', 'office_dispatch', 'Bash'] });
  assert.equal(a[a.indexOf('--allowedTools') + 1], 'mcp__agent-office__team_ask');
});

test('HQ launch extras do not appear', () => {
  const hq = HQ.launchArgs({ dir: '/tmp/hq', mcpConfig: 'f' });
  assert.ok(hq.includes('Read') || hq.some((a) => /Read/.test(a)));
  assert.ok(!argv.some((a) => /Read\(/.test(a)));
  assert.notEqual(argv[flag('--tools') + 1], hq[hq.indexOf('--tools') + 1]);
});

test('persona carries the allowed projects and the access rules', () => {
  const sp = argv[flag('--append-system-prompt') + 1];
  assert.equal(sp, prompt);
  assert.match(sp, /Ada/); assert.match(sp, /Developer/); assert.match(sp, /- Alpha/); assert.match(sp, /- Beta/);
  assert.match(sp, /no access/); assert.match(sp, /do you mean X\?/);
});

test('team ids are not project tab ids', () => {
  for (const id of ['team:abc', 'team:123', 'team:s_1']) {
    assert.equal(P.parsePtyId(id), null, id);
    assert.equal(P.projectIdOfPty(id), null, id);
  }
  assert.equal(P.projectIdOfPty('proj1'), 'proj1');
  assert.equal(P.projectIdOfPty('proj1:3'), 'proj1');
  assert.deepEqual(P.parsePtyId('proj1:3'), { projectId: 'proj1', n: 3 });
});

test('a team id resolves to a synthetic project with its own folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-chat-'));
  P.setTeamRoot(root);
  const state = { projects: [], staff: [{ id: 'm1', name: 'Ada', accountId: 'acc2', model: 'sonnet' }] };
  const r = P.resolvePty(state, 'team:m1');
  assert.equal(r.project.id, 'team:m1'); assert.equal(r.project.teamLine, 'm1'); assert.equal(r.project.accountId, undefined, 'outside a project: Default, not the member account');
  assert.equal(r.dir, path.join(root, 'm1')); assert.equal(r.tab, null);
  assert.equal(P.resolvePty(state, 'team:nobody'), null);
  assert.ok(Object.isFrozen(r.project));
  P.setTeamRoot('');
});

test('main.js sites that split ids use the team-safe helpers', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(!/split\(':'\)\[[01]\]/.test(src), "no raw split(':') of a pty id left in main.js");
  for (const m of [/remoteTaskOpen\(P\.projectIdOfPty\(tab\)\)/, /P\.projectIdOfPty\(args\.desk\) === p\.id/, /handoffLocks\.has\(P\.projectIdOfPty\(ptyId\)\)/, /P\.projectIdOfPty\(k\) === projectId/]) assert.match(src, m);
});

test('session id: fresh start stores one, later start resumes it when the transcript exists', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-sid-'));
  const a = TC.sessionArgsFor(root, 'm1', () => false);
  assert.equal(a.args[0], '--session-id'); assert.equal(TC.readSid(root, 'm1'), a.sid);
  const b = TC.sessionArgsFor(root, 'm1', (sid) => sid === a.sid);
  assert.deepEqual(b.args, ['--resume', a.sid]); assert.equal(b.resumed, true);
  const c = TC.sessionArgsFor(root, 'm1', () => false);
  assert.equal(c.args[0], '--session-id'); assert.notEqual(c.sid, a.sid);
});

test('a member chat trusts its own cwd before launch (no trust-folder prompt)', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const PD = require('../src/project-data.js');
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /project\.teamLine && configDir\) try \{ PD\.trustFolder\(configDir, app\.getPath\('home'\), cwd\); \} catch \(e\) \{ console\.error\('team trust:'/);
  assert.ok(src.indexOf("console.error('team trust:'") < src.indexOf('TC.buildMemberChatArgs'), 'trusted before the args are built');
  // behaviour on a temp account dir and home (never the real ~/.claude.json)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-team-trust-'));
  const configDir = path.join(tmp, 'acct'); const cwd = path.join(tmp, 'team', 's-abc123'); fs.mkdirSync(configDir); fs.mkdirSync(cwd, { recursive: true });
  PD.trustFolder(configDir, tmp, cwd);
  assert.equal(PD.trustFolder(configDir, tmp, cwd), false, 'already trusted: a second call writes nothing');
  const written = JSON.parse(fs.readFileSync(fs.existsSync(path.join(configDir, '.claude.json')) ? path.join(configDir, '.claude.json') : path.join(tmp, '.claude.json'), 'utf8'));
  assert.ok(PD.folderTrusted(written.projects, cwd), 'the member folder is trusted');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('desk argv: memberArgs come before --settings so the prompt is not swallowed by a variadic flag', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /\.\.\.memberArgs, \.\.\.\(settingsArg \? \['--settings', settingsArg\] : \[\]\)\], resumeArgs/);
  const R = require('../src/resume.js'); const ST = require('../src/staff.js');
  const deny = ST.denyArgs({ id: 'm', name: 'M', tools: { deny: ['Bash'] } }, []);
  const args = R.claudeArgs(['--model', 'x', ...deny, '--settings', '{}'], [], 'do the task', { always: true });
  assert.equal(args[args.length - 1], 'do the task');
  assert.equal(args[args.length - 2], '{}');
});
