// Staff account rules: inside a project a desk uses the project's account; outside any project a member line starts
// on Default and moves to the best other account at a usage limit (no prompt, no cap), else waits.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/projects.js');
const TA = require('../src/team-account.js');
const TC = require('../src/team-chat.js');

const NOW = 1_000_000_000_000;
const acc = (id, pct, extra = {}) => ({ id, provider: 'claude', auth: { state: 'in' }, usage: pct == null ? null : { fiveHour: { pct, resetsAt: NOW + 3_600_000 } }, ...extra });
const member = { id: 's-a1b2c3', name: 'Ayse', role: { preset: 'qa' }, accountId: 'work', projects: 'all' };

test('in-project desk uses the project account and follows its limit fallback', () => {
  const state = { accounts: [{ id: 'default' }, { id: 'work' }, { id: 'spare' }], staff: [member],
    projects: [{ id: 'p1', dir: '/w/p1', accountId: 'spare', homeAccount: 'default', tabs: [{ n: 2, staffId: member.id }] }] };
  assert.equal(P.resolvePty(state, 'p1:2').project.accountId, 'spare', 'not the member’s own account');
  assert.equal(P.followsProjectAccount(state, 'p1:2'), true);
  assert.deepEqual(P.ptyIdsOf(state.projects[0]).filter((id) => P.followsProjectAccount(state, id)), ['p1', 'p1:2'], 'moves with the project');
  const next = P.fallbackTo(state, 'p1', 'work');
  assert.equal(P.resolvePty(next, 'p1:2').project.accountId, 'work', 'the project’s own fallback path moves the desk');
});

test('out-of-project member line starts on Default', () => {
  P.setTeamRoot?.('/team');
  const state = { accounts: [{ id: 'default' }, { id: 'work' }], staff: [member], projects: [], hq: { accountId: 'work' } };
  const line = TC.teamLineProject(member, '/team', { lineAccountId: TA.lineAccountOf(state, member.id) });
  assert.equal(line.accountId, undefined, 'no member account, no HQ account: Default');
});

test('at the limit the line moves to the account with the most remaining quota, repeatedly, without a prompt', () => {
  let state = { accounts: [{ id: 'default' }, { id: 'a' }, { id: 'b' }, { id: 'c' }] };
  const accounts = [acc('default', 100), acc('a', 80), acc('b', 10), acc('c', 40)];
  const marks = { default: { at: NOW, until: NOW + 3_600_000, firmUntil: NOW + 3_600_000 } };
  const p1 = TA.planLineMove({ current: 'default', accounts, marks, now: NOW });
  assert.equal(p1.id, 'b', 'the emptiest free account');
  state = TA.withLineAccount(state, member.id, p1.id);
  assert.equal(TA.lineAccountOf(state, member.id), 'b');
  const marks2 = { ...marks, b: { at: NOW, until: NOW + 3_600_000, firmUntil: NOW + 3_600_000 } };
  const p2 = TA.planLineMove({ current: 'b', accounts, marks: marks2, now: NOW });
  assert.equal(p2.id, 'c', 'a second switch, no cap');
  state = TA.withLineAccount(state, member.id, p2.id);
  const marks3 = { ...marks2, c: marks2.b, a: marks2.b };
  const p3 = TA.planLineMove({ current: 'c', accounts, marks: marks3, now: NOW });
  assert.equal(p3.id, undefined, 'every account limited: wait');
  assert.equal(p3.wait, NOW + 3_600_000, 'for the earliest reset');
});

test('lineAccountOf ignores a gone account; moving back to Default clears the choice', () => {
  const state = { accounts: [{ id: 'default' }, { id: 'a' }], teamAccounts: { x: 'gone', y: 'a' } };
  assert.equal(TA.lineAccountOf(state, 'x'), '');
  assert.equal(TA.lineAccountOf(state, 'y'), 'a');
  assert.equal(TA.lineAccountOf(TA.withLineAccount(state, 'y', 'default'), 'y'), '');
});

test('decideLineLimit: marks the limited account, picks the best other, waits when all are limited', () => {
  const accounts = [acc('default', 100), acc('a', 70), acc('b', 20)];
  const d = TA.decideLineLimit({ hit: { at: NOW, resetsAt: NOW + 3_600_000 }, current: 'default', accounts, now: NOW });
  assert.equal(d.stale, false);
  assert.equal(d.mark.until, NOW + 3_600_000);
  assert.equal(d.plan.id, 'b');
  const all = TA.decideLineLimit({ hit: { at: NOW, resetsAt: NOW + 3_600_000 }, current: 'default', accounts: [acc('default', 100), acc('a', 100)], marks: { a: { at: NOW, until: NOW + 7_200_000, firmUntil: NOW + 7_200_000 } }, now: NOW });
  assert.equal(all.plan.id, undefined);
  assert.equal(all.plan.wait, NOW + 3_600_000, 'the earliest reset');
  const stale = TA.decideLineLimit({ hit: { at: NOW - 10, resetsAt: NOW - 5 }, current: 'default', accounts, now: NOW });
  assert.equal(stale.stale, true);
  assert.equal(stale.mark, null);
});

test('unknown usage ranks after accounts with a known reading', () => {
  const order = TA.orderByRemaining([acc('unk', null), acc('full', 90), acc('empty', 5)], NOW).map((a) => a.id);
  assert.deepEqual(order, ['empty', 'full', 'unk']);
  const marks = { default: { at: NOW, until: NOW + 3_600_000, firmUntil: NOW + 3_600_000 } };
  assert.equal(TA.planLineMove({ current: 'default', accounts: [acc('default', 100), acc('unk', null), acc('full', 90)], marks, now: NOW }).id, 'full');
});

test('self reset: no other account free but the current one is free again -> selfFree (also when the hit is stale)', () => {
  const hit = { at: NOW - 10_000, resetsAt: NOW - 1000, type: null, text: '' };   // already reset
  const d = TA.decideLineLimit({ hit, current: 'default', accounts: [acc('default', 10)], model: null, now: NOW });
  assert.equal(d.stale, true);
  assert.equal(d.plan.id, undefined);
  assert.equal(d.selfFree, true);
  const live = { at: NOW, resetsAt: NOW + 3_600_000, type: null, text: '' };
  const d2 = TA.decideLineLimit({ hit: live, current: 'default', accounts: [acc('default', 100)], model: null, now: NOW });
  assert.equal(d2.selfFree, false, 'still limited: wait');
  assert.ok(d2.plan.wait);
});

test('null line model: a model-only hit moves A->B once and does not ping-pong back to A', () => {
  const hit = { at: NOW, resetsAt: NOW + 3_600_000, type: 'opus', text: "You've hit your Opus limit" };
  const accounts = [acc('a', 50), acc('b', 40)];
  const fam = require('../src/fallback.js').limitFamily(hit);
  const d1 = TA.decideLineLimit({ hit, current: 'a', accounts, model: null, now: NOW });
  if (!fam) { assert.equal(d1.plan.id, 'b'); return; }
  assert.equal(d1.plan.id, 'b');
  const FB = require('../src/fallback.js');
  const modelMarks = { [FB.modelMarkKey('a', fam)]: d1.mark };
  const hitB = { at: NOW + 5000, resetsAt: NOW + 3_600_000, type: 'opus', text: hit.text };
  const d2 = TA.decideLineLimit({ hit: hitB, current: 'b', accounts, model: null, modelMarks, now: NOW + 5000 });
  assert.notEqual(d2.plan?.id, 'a', 'A is still limited for that model');
});

test('another model family hit keeps the line in place (sub-agent limit)', () => {
  const FB = require('../src/fallback.js');
  const hit = { at: NOW, resetsAt: NOW + 3_600_000, type: 'opus', text: "You've hit your Opus limit" };
  if (!FB.limitFamily(hit)) return;
  const d = TA.decideLineLimit({ hit, current: 'a', accounts: [acc('a', 50), acc('b', 40)], model: 'claude-sonnet-4-5', now: NOW });
  assert.equal(d.keep, true);
  assert.ok(d.mark, 'the mark is kept');
});

test('teamAccounts persistence round-trip drops gone accounts and Default', () => {
  const accounts = [{ id: 'default' }, { id: 'a' }];
  const raw = JSON.parse(JSON.stringify(TA.withLineAccount({ accounts }, 's-1', 'a').teamAccounts));
  assert.deepEqual(TA.normalizeTeamAccounts({ ...raw, 's-2': 'gone', 's-3': 'default', 's-4': 7 }, accounts), { 's-1': 'a' });
  assert.deepEqual(TA.normalizeTeamAccounts(null, accounts), {});
  assert.deepEqual(TA.normalizeTeamAccounts([1], accounts), {});
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PD = require('../src/project-data.js');

test('migration: copies workspace data, keeps lines on their old account, is idempotent', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-mig-')));
  const home = path.join(tmp, 'home');
  const workCfg = path.join(tmp, 'work-cfg');
  const dir = path.join(tmp, 'ws');
  fs.mkdirSync(home); fs.mkdirSync(dir);
  const slug = (d) => d.replace(/[^A-Za-z0-9]/g, '-');
  const sid = '11111111-2222-3333-4444-555555555555';
  const src = path.join(workCfg, 'projects', slug(dir));
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, `${sid}.jsonl`), '{"type":"user"}\n');
  const s0 = { accounts: [{ id: 'default' }, { id: 'work', configDir: workCfg }, { id: 'gone-src', configDir: path.join(tmp, 'missing') }],
    hq: { accountId: 'work' },
    staff: [{ id: 's-1', accountId: 'work' }, { id: 's-2' }, { id: 's-3', accountId: 'gone-src' }],
    projects: [{ id: 'p', dir: '/x', accountId: 'work' }, { id: 'me', staffOwner: 's-1', dir, accountId: 'work', homeAccount: 'default' }, { id: 'me3', staffOwner: 's-3', dir: path.join(tmp, 'ws3'), accountId: 'gone-src' }, { id: 'me2', staffOwner: 's-2' }] };
  const s1 = TA.migratePersonal(s0, { home, move: PD.moveProjectData, hasLine: (id) => id !== 's-2' });
  assert.equal(s1.personalAcctMigrated, true);
  assert.equal(s1.projects[0].accountId, 'work', 'a normal project is untouched');
  assert.equal(s1.projects[1].accountId, 'default');
  assert.equal(s1.projects[1].homeAccount, undefined);
  assert.equal(s1.projects[2].accountId, 'default', 'a missing source folder does not break the migration');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'projects', slug(dir), `${sid}.jsonl`)), 'the transcript is copied into Default');
  assert.deepEqual(s1.teamAccounts, { 's-1': 'work', 's-3': 'gone-src' }, 'members with a line keep their previous account (own, else HQ)');
  const TCm = require('../src/team-chat.js');
  const root = path.join(tmp, 'team');
  fs.mkdirSync(root, { recursive: true });
  TCm.writeSid(root, 's-1', sid);
  assert.equal(TCm.sessionArgsFor(root, 's-1', (x) => x === sid).resumed, true, 'the session stays resumable');
  assert.equal(TA.lineAccountOf(s1, 's-1'), 'work');
  const again = TA.migratePersonal({ ...s1, projects: [{ ...s1.projects[1], accountId: 'work' }], teamAccounts: {} }, { home, move: () => { throw new Error('must not run'); } });
  assert.equal(again.projects[0].accountId, 'work', 'flag set: no repeat');
  assert.deepEqual(again.teamAccounts, {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('personal workspace with every account limited waits for the earliest reset (no second model)', () => {
  const FB = require('../src/fallback.js');
  const marks = { a: { at: NOW, until: NOW + 7_200_000, firmUntil: NOW + 7_200_000 }, b: { at: NOW, until: NOW + 3_600_000, firmUntil: NOW + 3_600_000 } };
  const accounts = [acc('a', 100), acc('b', 100)];
  const args = { choice: null, model: 'claude-opus-4-1', own: 'claude-opus-4-1', current: 'a', home: null, accounts, marks, modelMarks: {}, now: NOW };
  const second = FB.secondModel({ current: 'claude-opus-4-1', setting: undefined, order: require('../src/projects.js').MODEL_ORDER });
  assert.ok(second, 'a normal project would have a second model');
  assert.equal(TA.secondFor({ staffOwner: 's-1' }, second), null);
  const plan = FB.planLimitMove({ ...args, second: TA.secondFor({ staffOwner: 's-1' }, second) });
  assert.equal(plan.id, undefined);
  assert.ok(plan.wait, 'waits');
});

test('migration: a desk whose member had its own account gets its data copied to the project account', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-desk-')));
  const home = path.join(tmp, 'home'); const memCfg = path.join(tmp, 'mem-cfg'); const projCfg = path.join(tmp, 'proj-cfg'); const dir = path.join(tmp, 'proj');
  fs.mkdirSync(home); fs.mkdirSync(dir);
  const sid = '99999999-2222-3333-4444-555555555555';
  const src = path.join(memCfg, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, `${sid}.jsonl`), '{"type":"user"}\n');
  const s0 = { accounts: [{ id: 'default' }, { id: 'mem', configDir: memCfg }, { id: 'proj', configDir: projCfg }, { id: 'same', configDir: path.join(tmp, 'same') }],
    staff: [{ id: 's-1', accountId: 'mem' }, { id: 's-2', accountId: 'proj' }],
    projects: [{ id: 'p', dir, accountId: 'proj', tabs: [{ n: 2, staffId: 's-1' }, { n: 3, staffId: 's-2' }] }] };
  const calls = [];
  const s1 = TA.migratePersonal(s0, { home, move: (a) => { calls.push(a); return PD.moveProjectData(a); } });
  assert.equal(calls.length, 1, 'only the desk with a different account is copied');
  assert.equal(calls[0].from, memCfg);
  assert.equal(calls[0].to, projCfg);
  assert.ok(fs.existsSync(path.join(projCfg, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'), `${sid}.jsonl`)), 'the desk transcript is in the project account');
  assert.equal(s1.projects[0].accountId, 'proj');
  const calls2 = [];
  TA.migratePersonal({ ...s0, personalAcctMigrated: true }, { home, move: (a) => calls2.push(a) });
  assert.equal(calls2.length, 0, 'idempotent');
  fs.rmSync(tmp, { recursive: true, force: true });
});
