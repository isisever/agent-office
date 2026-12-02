// Office Team phase 2: member approval, tool limits and desk isolation rules.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ST = require('../src/staff.js');
const DI = require('../src/desk-isolation.js');

const base = { id: 's-a1b2c3', name: 'Ayse', role: { preset: 'qa' }, projects: ['p1', 'p2'] };

test('permission fields are sanitized and defaults are not stored', () => {
  const m = ST.normalizeMember({ ...base, approval: 'full', deny: ['bash', 'bogus', 'web', 'bash'], fullOk: ['p1', 'zz-other', 5] });
  assert.equal(m.approval, 'full');
  assert.deepEqual(m.deny, ['bash', 'web']);
  assert.deepEqual(m.fullOk, ['p1'], 'only projects the member works on');
  const d = ST.normalizeMember({ ...base, approval: 'weird', deny: 'bash', fullOk: ['p1'] });
  assert.equal(d.approval, undefined); assert.equal(d.deny, undefined); assert.equal(d.fullOk, undefined);
  assert.equal(ST.normalizeMember({ ...base, approval: 'ask', fullOk: ['p1'] }).fullOk, undefined, 'fullOk only travels with full');
  assert.equal(ST.normalizeMember({ ...base, approval: 'inherit' }).approval, undefined);
  assert.deepEqual(ST.normalizeMember({ ...base, projects: 'all', approval: 'full', fullOk: ['p9'] }).fullOk, ['p9']);
});

test('effective mode: stricter of member and project; Full needs a confirmed project', () => {
  const E = ST.effectiveApproval;
  assert.equal(E({}, 'edits', 'p1'), 'edits');
  assert.equal(E({ approval: 'ask' }, 'full', 'p1'), 'ask');
  assert.equal(E({ approval: 'edits' }, 'ask', 'p1'), 'ask', 'never looser than the project');
  assert.equal(E({ approval: 'edits' }, 'full', 'p1'), 'edits');
  assert.equal(E({ approval: 'full' }, 'ask', 'p1'), 'ask', 'unconfirmed full is inherit');
  assert.equal(E({ approval: 'full', fullOk: ['p1'] }, 'ask', 'p1'), 'full');
  assert.equal(E({ approval: 'full', fullOk: ['p1'] }, 'ask', 'p2'), 'ask');
  const all = { approval: 'full', projects: 'all', fullOk: ['p2'] };
  assert.equal(E(all, 'ask', 'p2'), 'full'); assert.equal(E(all, 'edits', 'p3'), 'edits', "'all' confirms nothing by itself");
});

test('withMemberPermissions applies the cap and the confirmed Full', () => {
  const proj = { id: 'p1', skipPermissions: true };
  const cap = ST.withMemberPermissions(proj, { ...base, approval: 'ask' }, []);
  assert.notEqual(cap.skipPermissions, true);
  assert.deepEqual(ST.memberEditsArgs({ approval: 'edits' }, proj), ['--permission-mode', 'acceptEdits']);
  assert.deepEqual(ST.memberEditsArgs({ approval: 'ask' }, proj), []);
  const up = ST.withMemberPermissions({ id: 'p1' }, { ...base, approval: 'full', fullOk: ['p1'] }, []);
  assert.equal(up.skipPermissions, true);
  assert.equal(ST.withMemberPermissions({ id: 'p1' }, { ...base, approval: 'full' }, []).skipPermissions, undefined);
});

test('deny groups become disallowed tools', () => {
  assert.deepEqual(ST.denyArgs({}), []);
  assert.deepEqual(ST.denyArgs({ deny: ['bash', 'web'] }), ['--disallowedTools', 'Bash', 'WebFetch', 'WebSearch']);
});

test('changing approval, deny or fullOk never restarts a desk', () => {
  const a = ST.normalizeMember(base);
  const b = ST.normalizeMember({ ...base, approval: 'full', deny: ['mcp'], fullOk: ['p1'] });
  assert.equal(ST.deskRestartNeeded(a, b), false);
  assert.equal(ST.deskRestartNeeded(a, ST.normalizeMember({ ...base, name: 'Other' })), true);
});

test('isolation rules cover other projects, state.json and ~/.claude.json, never the desk itself', () => {
  const rules = DI.isolationRules({
    projects: [{ id: 'p1', dir: '/w/mine' }, { id: 'p2', dir: '/w/other' }, { id: 'p3', dir: '/w/mine/nested' }, { id: 'p4' }],
    selfId: 'p1', selfDirs: ['/w/mine', '/w/mine-wt'], userDataDir: '/u/Agent Office', home: '/h',
  });
  assert.ok(rules.includes('Read(//w/other/**)') && rules.includes('Edit(//w/other/**)') && rules.includes('Write(//w/other/**)') && rules.includes('Bash(*/w/other*)'));
  assert.ok(rules.includes('Read(//u/Agent Office/state.json)') && rules.includes('Read(//h/.claude.json)') && rules.includes('Bash(*/h/.claude.json*)'));
  assert.ok(!rules.some((r) => r.includes('/w/mine')), 'own and nested folders stay open');
  const merged = JSON.parse(DI.withIsolation(JSON.stringify({ permissions: { deny: ['Read(x)'], allow: ['Bash(ls)'] } }), rules));
  assert.ok(merged.permissions.deny.includes('Read(x)') && merged.permissions.allow[0] === 'Bash(ls)' && merged.permissions.deny.length > 5);
  assert.ok(JSON.parse(DI.withIsolation(null, rules)).permissions.deny.length > 0);
});

test('deny mcp expands to one entry per loaded server and keeps the office and mail servers', () => {
  const args = ST.denyArgs({ deny: ['mcp', 'web'] }, ['agent-office', 'agent-office-mail', 'github', 'my.srv', 'bad name', 'github']);
  assert.deepEqual(args, ['--disallowedTools', 'mcp__github', 'mcp__my.srv', 'WebFetch', 'WebSearch']);
  assert.deepEqual(ST.denyArgs({ deny: ['mcp'] }, ['agent-office']), []);
  assert.ok(!ST.denyArgs({ deny: ['mcp'] }, ['x']).some((a) => a.includes('*')));
});

test('isolation skips Bash rules for folders with parentheses', () => {
  const DI2 = require('../src/desk-isolation.js');
  const rules = DI2.isolationRules({ projects: [{ id: 'a', dir: '/x/mine' }, { id: 'b', dir: '/x/other (copy)' }], selfId: 'a', selfDirs: ['/x/mine'], userDataDir: '/u', home: '/h' });
  assert.ok(rules.some((r) => r.startsWith('Read(') && r.includes('other (copy)')));
  assert.ok(!rules.some((r) => r.startsWith('Bash(') && r.includes('(copy)')));
});
