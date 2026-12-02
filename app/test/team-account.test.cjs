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

test('main.js checkTeamLines uses decideLineLimit and no approval step', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  const body = src.slice(src.indexOf('function checkTeamLines('), src.indexOf('/** A running tab that can restart'));
  assert.match(body, /TAC\.decideLineLimit\(/);
  assert.match(body, /TAC\.withLineAccount\(/);
  assert.doesNotMatch(body, /showMessageBox|confirm\(|dialog\./);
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

test('migration: personal workspaces move to Default once; normal projects untouched; second run is a no-op', () => {
  const s0 = { projects: [{ id: 'p', accountId: 'work' }, { id: 'me', staffOwner: 's-1', accountId: 'work', homeAccount: 'default' }, { id: 'me2', staffOwner: 's-2' }] };
  const s1 = TA.migratePersonal(s0);
  assert.equal(s1.personalAcctMigrated, true);
  assert.equal(s1.projects[0].accountId, 'work');
  assert.equal(s1.projects[1].accountId, 'default');
  assert.equal(s1.projects[1].homeAccount, undefined);
  const s2 = TA.migratePersonal({ ...s1, projects: [{ ...s1.projects[1], accountId: 'work' }] });
  assert.equal(s2.projects[0].accountId, 'work', 'flag set: no repeat');
});
