'use strict';
// Office Team member line tools (Phase 3b): the decision logic behind team_projects / team_status / team_work.
// Pure: the caller (main.js teamTool) passes the member record it read from state for the line's own staff id, so a
// model can never name another member. Nothing here reads or changes staff settings, approvals or permissions.
const ST = require('./staff.js');

const TEAM_TOOLS = [
  {
    name: 'team_projects',
    description: 'Lists the projects of this office by name. Each entry says whether you may work in it. Nothing else is shown about projects you may not use.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'team_status',
    description: 'Read-only summary of one project you may work in: its desk state and the recent tasks on the board. Give the exact project name. When it answers "ambiguous", ask the person "do you mean X?" and wait.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'Exact project name.' } }, required: ['project'], additionalProperties: false },
  },
  {
    name: 'team_work',
    description: 'Gives a task to your own desk in one project you may work in. Give the exact project name and a self-contained task (at most 8 KB). When it answers "ambiguous", ask the person "do you mean X?" and wait.',
    inputSchema: {
      type: 'object',
      properties: { project: { type: 'string', description: 'Exact project name.' }, task: { type: 'string', description: 'What to do, self-contained.' }, title: { type: 'string', description: 'Short title (at most 80 characters).' } },
      required: ['project', 'task'], additionalProperties: false,
    },
  },
];
const TEAM_TOOL_NAMES = new Set(TEAM_TOOLS.map((t) => t.name));
const TASK_MAX = 8 * 1024;
const CANDIDATES_MAX = 3;

const norm = (s) => String(s ?? '').toLowerCase().replace(/ı/g, 'i').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function editDistance(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** Projects a member may even see by name: never HQ, never another member's personal workspace. */
const visibleTo = (member, projects) => (Array.isArray(projects) ? projects : []).filter((p) => p && !p.hq && (!p.staffOwner || p.staffOwner === member?.id));

/** 0 = no relation; 100 exact name or id; 95 equal after normalising; 60..80 fuzzy. */
function score(query, p) {
  const q = String(query ?? '').trim();
  if (!q) return 0;
  if (q === p.id || q === p.name) return 100;
  const a = norm(q), b = norm(p.name);
  if (!a || !b) return 0;
  if (a === b) return 95;
  const at = a.split(' '), bt = b.split(' ');
  if (bt.includes(a) || b.startsWith(`${a} `) || a.startsWith(`${b} `)) return 80;
  if (at.every((t) => bt.includes(t)) || bt.every((t) => at.includes(t))) return 70;
  if (b.includes(a) && a.length >= 3) return 65;
  if (Math.min(a.length, b.length) >= 5 && editDistance(a, b) <= 2) return 60;
  return 0;
}

/**
 * Project resolution for a member line. { kind: 'match', project } for an exact name/id (or unique equal-after-
 * normalising name); { kind: 'ambiguous', candidates: [name] } for anything fuzzy (the model must ask the person);
 * { kind: 'unknown' }. A personal workspace of another member is never seen.
 */
function resolveProject(member, projects, query) {
  const vis = visibleTo(member, projects);
  const scored = vis.map((p) => ({ p, s: score(query, p) })).filter((x) => x.s > 0).sort((x, y) => y.s - x.s);
  if (!scored.length) return { kind: 'unknown' };
  const top = scored[0];
  const tied = scored.filter((x) => x.s === top.s);
  if (top.s >= 95 && tied.length === 1) return { kind: 'match', project: top.p };
  return { kind: 'ambiguous', candidates: scored.slice(0, CANDIDATES_MAX).map((x) => x.p.name) };
}

/** team_projects: names and whether this member may work there; no directory or detail for a project it may not use. */
function listProjects(member, projects) {
  return { projects: visibleTo(member, projects).map((p) => ({ name: p.name, access: ST.mayWork(member, p) })) };
}

/**
 * What a team_status / team_work call may do. → { ok: true, project } or { ok: false, reason, ... } (the tool result).
 * `op` is 'status' or 'work'. `ctx` = { member, projects, staff, defs }; `member` comes from the line's own staff id.
 */
function authorize(op, ctx, args) {
  const { member, projects, staff, defs } = ctx;
  if (!member) return { ok: false, reason: 'unknown-member' };
  const query = typeof args?.project === 'string' ? args.project : '';
  const r = resolveProject(member, projects, query);
  if (r.kind === 'unknown') return { ok: false, reason: 'unknown-project', message: `There is no project called "${query.slice(0, 64)}" in this office.` };
  if (r.kind === 'ambiguous') return { ok: false, reason: 'ambiguous', candidates: r.candidates, message: `Ask the person: do you mean ${r.candidates.join(' or ')}? Do nothing for this project until they answer.` };
  const p = r.project;
  if (!ST.mayWork(member, p)) return { ok: false, reason: 'no-access', project: p.name, message: `You have no access to ${p.name}.` };
  if (op === 'work') {
    if (p.staffOwner && p.staffOwner !== member.id) return { ok: false, reason: 'no-access', project: p.name, message: `You have no access to ${p.name}.` };
    if (ST.routeMember(member, p, staff, defs).mode !== 'own') return { ok: false, reason: 'not-assigned', project: p.name, message: `${p.name} is not assigned to you.` };
    const task = typeof args?.task === 'string' ? args.task.trim() : '';
    if (!task) return { ok: false, reason: 'empty-task' };
    if (Buffer.byteLength(task, 'utf8') > TASK_MAX) return { ok: false, reason: 'too-large' };
  }
  return { ok: true, project: p };
}

module.exports = { TEAM_TOOLS, TEAM_TOOL_NAMES, TASK_MAX, resolveProject, listProjects, authorize, visibleTo, norm };
