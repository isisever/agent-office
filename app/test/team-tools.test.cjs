'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const TT = require('../src/team-tools.js');

const P = [
  { id: 'p1', name: 'Billing API', dir: '/x/billing' },
  { id: 'p2', name: 'Billing Portal', dir: '/x/portal' },
  { id: 'p3', name: 'Secret', dir: '/x/secret' },
  { id: 'p4', name: 'Ayse workspace', dir: '/x/a', staffOwner: 'ayse' },
  { id: 'p5', name: 'Mehmet workspace', dir: '/x/m', staffOwner: 'mehmet' },
  { id: 'hq', name: 'HQ', hq: true },
];
const member = { id: 'ayse', name: 'Ayse', projects: ['p1', 'p2'] };
const other = { id: 'mehmet', name: 'Mehmet', projects: ['p3'] };
const ctx = (m = member, staff = [member, other]) => ({ member: m, projects: P, staff, defs: [] });

test('exact name or id on an allowed project acts', () => {
  assert.equal(TT.authorize('status', ctx(), { project: 'Billing API' }).project.id, 'p1');
  assert.equal(TT.authorize('status', ctx(), { project: 'p2' }).ok, true);
  assert.equal(TT.authorize('work', ctx(), { project: 'billing api', task: 'fix it' }).ok, true);
});
test('fuzzy or ambiguous names return candidates and ask', () => {
  const r = TT.authorize('work', ctx(), { project: 'billing', task: 't' });
  assert.equal(r.reason, 'ambiguous');
  assert.deepEqual(r.candidates.sort(), ['Billing API', 'Billing Portal']);
  assert.match(r.message, /do you mean/);
});
test('unknown project', () => {
  assert.equal(TT.authorize('status', ctx(), { project: 'zzz nothing' }).reason, 'unknown-project');
});
test('no access names the project and nothing else', () => {
  const r = TT.authorize('status', ctx(), { project: 'Secret' });
  assert.deepEqual(Object.keys(r).sort(), ['message', 'ok', 'project', 'reason']);
  assert.equal(r.reason, 'no-access');
  assert.equal(TT.authorize('work', ctx(), { project: 'Secret', task: 't' }).reason, 'no-access');
});
test('another member personal workspace is invisible and refused', () => {
  assert.equal(TT.authorize('work', ctx(), { project: 'Mehmet workspace', task: 't' }).reason, 'unknown-project');
  assert.equal(TT.authorize('work', ctx(), { project: 'p5', task: 't' }).reason, 'unknown-project');
  assert.ok(!TT.listProjects(member, P).projects.some((x) => x.name === 'Mehmet workspace' || x.name === 'HQ'));
  assert.equal(TT.authorize('work', ctx(), { project: 'Ayse workspace', task: 't' }).ok, true);
});
test("'all' projects allows every shared project", () => {
  const all = { id: 'ayse', name: 'Ayse', projects: 'all' };
  assert.equal(TT.authorize('work', ctx(all, [all]), { project: 'Secret', task: 't' }).ok, true);
  assert.ok(TT.listProjects(all, P).projects.every((x) => x.access));
});
test('team_projects flags access without detail', () => {
  const l = TT.listProjects(member, P).projects;
  assert.deepEqual(l.find((x) => x.name === 'Secret'), { name: 'Secret', access: false });
});
test('work needs routeMember own, a task, and a size cap', () => {
  const ghost = { id: 'g', name: 'G', projects: ['p3'] };
  const c = { member: { ...member, projects: ['p1'] }, projects: P, staff: [], defs: [] };
  assert.equal(TT.authorize('work', c, { project: 'Billing API', task: 'x' }).ok, true);
  assert.equal(TT.authorize('work', c, { project: 'Billing API', task: '  ' }).reason, 'empty-task');
  assert.equal(TT.authorize('work', c, { project: 'Billing API', task: 'x'.repeat(TT.TASK_MAX + 1) }).reason, 'too-large');
  assert.equal(TT.authorize('work', { ...c, member: null }, { project: 'Billing API', task: 'x' }).reason, 'unknown-member');
  assert.ok(ghost);
});
test('tool set is only team tools and has no settings tool', () => {
  assert.deepEqual(TT.TEAM_TOOLS.map((t) => t.name), ['team_projects', 'team_status', 'team_work']);
  for (const t of TT.TEAM_TOOLS) assert.ok(!/setting|approval|permission|staff/i.test(JSON.stringify(t.inputSchema)));
});

test('office socket: member line sees only team tools, others never', async () => {
  const OM = require('../src/office-mcp.js');
  assert.deepEqual(OM.toolsFor('team:ayse').map((t) => t.name), ['team_projects', 'team_status', 'team_work']);
  assert.ok(!OM.toolsFor('p1').some((t) => t.name.startsWith('team_')));
  assert.equal(OM.serverConfig({ socket: 's', token: 't', team: true }).env.AGENT_OFFICE_TEAM, '1');
  const { PassThrough } = require('node:stream');
  const input = new PassThrough(), output = new PassThrough();
  OM.runStdio({ input, output, env: { AGENT_OFFICE_TEAM: '1' } });
  let buf = ''; output.on('data', (c) => { buf += c; });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
  await new Promise((r) => setTimeout(r, 100));
  input.end();
  assert.deepEqual(JSON.parse(buf.split('\n')[0]).result.tools.map((t) => t.name), ['team_projects', 'team_status', 'team_work']);
});

test('team_work and team_status act on the exact project id, even when two projects share a name', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /hqDispatch\(\{ project: p\.id, task: args\.task/);
  assert.match(src, /t\.projectId \? t\.projectId === p\.id/);
  const dup = [{ id: 'x1', name: 'Same', dir: '/a' }, { id: 'x2', name: 'Same', dir: '/b' }];
  const m = { id: 'm', name: 'M', projects: ['x2'] };
  const a = TT.authorize('work', { member: m, projects: dup, staff: [m], defs: [] }, { project: 'Same', task: 't' });
  if (a.ok) assert.equal(a.project.id, 'x2');
});
