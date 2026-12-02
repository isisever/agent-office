'use strict';
// Office Team member chat line (Phase 3a): a locked-down Claude Code session per staff member, id `team:<staffId>`.
// It is not a project tab: it never lives in state.projects, has no tabs, and its id must never be split like one.
// Pure helpers only (argv, prompt, ids, session file) so the launch can be tested without Electron.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TEAM_PREFIX = 'team:';
const SERVER = 'agent-office';
// office tools a member line never gets (it talks and delegates through team tools; real work happens on desks)
const DENIED_OFFICE_TOOLS = ['office_dispatch', 'office_machines', 'office_project', 'office_reports'];
const STAFF_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const isTeamLineId = (id) => typeof id === 'string' && id.startsWith(TEAM_PREFIX);
const teamLineId = (staffId) => `${TEAM_PREFIX}${staffId}`;
/** The staff id of a `team:<id>` line id, or '' (not a team id, or a malformed one). */
const staffIdOf = (id) => {
  if (!isTeamLineId(id)) return '';
  const s = id.slice(TEAM_PREFIX.length);
  return STAFF_ID_RE.test(s) ? s : '';
};
const teamDirOf = (root, staffId) => path.join(root, staffId);

/** The synthetic, frozen project a member line runs as (never in state.projects). */
function teamLineProject(member, root, { lineAccountId = '' } = {}) {
  if (!member || !STAFF_ID_RE.test(String(member.id || ''))) return null;
  // outside any project a member starts on the Default account (no accountId) and only moves at a usage limit (team-account.js)
  const accountId = lineAccountId || undefined;
  return Object.freeze({ id: teamLineId(member.id), dir: teamDirOf(root, member.id), name: String(member.name || member.id), manager: true, engine: 'claude', teamLine: member.id,
    ...(accountId ? { accountId } : {}), ...(member.model ? { bossModel: member.model } : {}) });
}

/**
 * System prompt of a member line: who the member is, which projects it may speak about, the access rules.
 * @param {{ name?: string, role?: string, department?: string, allowedProjects?: string[], team?: string[] }} [o]
 */
function memberChatPrompt({ name = '', role = '', department = '', allowedProjects = [], team = [] } = {}) {
  const projects = allowedProjects.map((p) => `- ${p}`).join('\n') || '- (none)';
  return [
    `You are ${name || 'a team member'}, a member of the owner's office team${role ? `, working as ${role}` : ''}${department ? ` in ${department}` : ''}.`,
    'You have no file, shell or web tools. You talk with the owner and delegate real work through your office tools.',
    '',
    'Projects you may work on:',
    projects,
    '',
    'Your office tools (the only tools you have):',
    '- team_projects: lists the projects you may talk about and work on. Call it when asked what you can access.',
    '- team_status: shows the board status of one project you may access. Pass the project name or id.',
    '- team_work: hands a task for one project to your own desk. Use it only when the owner asks for real work.',
    '',
    'Rules:',
    '- If asked about a project that is not on your list, or a tool answers no-access, say you have no access to it. Do not guess its contents and do not name anything beyond what the tool returned.',
    '- If a tool answers with candidates (an ambiguous or approximate name), ask "do you mean X?" with the closest allowed project and call again only after the owner confirms.',
    '- If asked what you can access, call team_projects and answer from its result only.',
    '- Answer in the language the owner writes in.',
    ...(team.length ? ['', 'Your teammates:', ...team.map((t) => `- ${t}`)] : []),
  ].join('\n');
}

/**
 * The whole argv of a member line (before resume/prompt arguments). Nothing of HQ's or a project's launch leaks in:
 * no plugin dir, no skill pack, no --settings, no inherited setting sources, built-in tools off, strict MCP with the
 * office server's file only, no permission bypass.
 * @param {{ mcpConfig: string, prompt: string, modelArgs?: string[], teamTools?: string[], server?: string, sessionArgs?: string[] }} o
 */
function buildMemberChatArgs({ mcpConfig, prompt, modelArgs = [], teamTools = [], server = SERVER, sessionArgs = [] }) {
  const allowed = teamTools.filter((t) => /^team_[a-z_]+$/.test(t)).map((t) => `mcp__${server}__${t}`);
  return [
    ...modelArgs,
    '--setting-sources', '',
    '--strict-mcp-config', ...(mcpConfig ? ['--mcp-config', mcpConfig] : []),
    '--permission-mode', 'default',
    '--tools', '',
    '--disable-slash-commands',
    '--disallowedTools', DENIED_OFFICE_TOOLS.map((t) => `mcp__${server}__${t}`).join(','),
    ...(allowed.length ? ['--allowedTools', allowed.join(',')] : []),
    '--append-system-prompt', prompt,
    ...sessionArgs,
  ];
}

// --- the member's resumable session id, kept beside its folder (not in staff.js, not readable by the session)
const sidFile = (root, staffId) => path.join(root, `${staffId}.session.json`);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function readSid(root, staffId) {
  try { const s = JSON.parse(fs.readFileSync(sidFile(root, staffId), 'utf8'))?.sid; return typeof s === 'string' && UUID_RE.test(s) ? s : ''; } catch { return ''; }
}
function writeSid(root, staffId, sid) {
  if (!UUID_RE.test(String(sid))) return false;
  try { fs.mkdirSync(root, { recursive: true, mode: 0o700 }); fs.writeFileSync(sidFile(root, staffId), JSON.stringify({ sid }), { mode: 0o600 }); return true; } catch { return false; }
}
/** Session args for a start: `--resume <sid>` when its transcript is there, else a fresh stored `--session-id`. */
function sessionArgsFor(root, staffId, hasTranscript) {
  const sid = readSid(root, staffId);
  if (sid && hasTranscript(sid)) return { args: ['--resume', sid], sid, resumed: true };
  const fresh = crypto.randomUUID();
  writeSid(root, staffId, fresh);
  return { args: ['--session-id', fresh], sid: fresh, resumed: false };
}

/** Last visible chat line of a transcript (.jsonl), tail only; '' when none. */
function lastPreview(file, max = 90) {
  let text = ''; let mine = false;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 131072);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0 && !text; i--) {
        let o; try { o = JSON.parse(lines[i]); } catch { continue; }
        if (o?.type !== 'user' && o?.type !== 'assistant') continue;
        const c = o.message?.content;
        const s = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => x.text).join(' ') : '';
        if (s && !s.startsWith('<')) { text = s.replace(/\s+/g, ' ').trim(); mine = o.type === 'user'; }
      }
    } finally { fs.closeSync(fd); }
  } catch { /* no transcript */ }
  return { text: text.length > max ? `${text.slice(0, max - 1)}…` : text, mine };
}

module.exports = { lastPreview, TEAM_PREFIX, SERVER, DENIED_OFFICE_TOOLS, isTeamLineId, teamLineId, staffIdOf, teamDirOf, teamLineProject, memberChatPrompt, buildMemberChatArgs, readSid, writeSid, sessionArgsFor };
