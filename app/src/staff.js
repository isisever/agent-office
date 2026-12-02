// Team: staff (contract v3.83): pure logic plus the preset role loader, no Electron; tested in test/staff.test.cjs.
// The team lives in Agent Office, not in the project folders: a staff member is a name, a role (a preset from
// roles/*.json, shipped like themes/ and skill-packs/, or the person's own role written on the member), an optional
// department label, an optional Claude account of its own, and the projects it may work on. Nothing here starts a
// session (desks: v3.83 step 3) or gives work (HQ: step 4). What the renderer also needs is in src/staff-view.mjs. With state.teamMode off the TEAM panel is not shown;
// the stored staff stays for when it is turned on again. Design: .claude/docs/design-staff.md.
const fs = require('fs');
const path = require('path');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;          // preset role ids
const STAFF_ID_RE = /^s-[0-9a-f]{6,16}$/;
const PROJECT_ID_RE = /^[\w-]{1,64}$/;
const STAFF_MAX = 50;
const { sanitizeAvatar } = require('./avatar-core.js');
const NAME_MAX = 40;
const DEPT_MAX = 30;
const DESC_MAX = 400;
const BRIEF_MAX = 4000;
// v3.84 the company's functions: a preset's department, in this order in the role picker; an own or custom role may
// also carry a free label (≤ 30)
const DEPARTMENTS = ['management', 'marketing', 'sales', 'operations', 'hr', 'finance', 'rnd'];
const CUSTOM_ID_RE = /^my-[0-9a-f]{6,16}$/;       // a role from the person's library (the wizard or the popup)
const CUSTOM_MAX = 60;
const TOOL_ID_RE = /^[\w-]{1,64}$/;               // an app-added MCP server's id (src/mcp-servers.js)

// eslint-disable-next-line no-control-regex
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
// eslint-disable-next-line no-control-regex
const textBlock = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
/** { en, tr } from either a { en, tr } object or one string. */
function bilingual(v, max) {
  if (typeof v === 'string') { const s = str(v, max); return s ? { en: s, tr: s } : null; }
  if (!v || typeof v !== 'object') return null;
  const en = str(v.en, max);
  const tr = str(v.tr, max);
  return en || tr ? { en: en || tr, tr: tr || en } : null;
}
/** A member's skill packs on top of its desk's project ({ [pack id]: on }); an old list means "on". */
function packMap(v) {
  const out = {};
  if (Array.isArray(v)) for (const id of packIds(v)) out[id] = true;
  else if (v && typeof v === 'object') for (const [k, on] of Object.entries(v)) if (ID_RE.test(k) && typeof on === 'boolean' && Object.keys(out).length < 30) out[k] = on;
  return out;
}
const packIds = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && ID_RE.test(x)))].slice(0, 12);

/**
 * A preset role file → { id, name, short?, department?, description, brief, skillPacks, tools?, writesCode }, or null
 * when it is not one. department: one of DEPARTMENTS (or a free label on a custom role); tools: names of MCP servers the
 * role works best with (a suggestion: the member popup ticks the app-added servers of those names for a new member).
 * @returns {{ id: string, name: { en: string, tr: string }, short?: { en: string, tr: string }, department?: string, description: { en: string, tr: string }, brief: string, skillPacks: string[], tools?: string[], writesCode: boolean, custom?: boolean } | null}
 */
function normalizeRoleDef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!ID_RE.test(id)) return null;
  const name = bilingual(raw.name, NAME_MAX);
  if (!name) return null;
  const description = bilingual(raw.description, DESC_MAX) || { en: '', tr: '' };
  const short = bilingual(raw.short, 8);
  const department = str(raw.department, DEPT_MAX);
  const tools = packIds(raw.tools);
  return {
    id, name, ...(short ? { short } : {}), ...(department ? { department } : {}), description, brief: textBlock(raw.brief, BRIEF_MAX),
    skillPacks: packIds(raw.skillPacks), ...(tools.length ? { tools } : {}), writesCode: raw.writesCode !== false,
  };
}

/** The preset roles shipped in `dir` (roles/*.json), sorted by file name; unreadable or malformed files are skipped. */
function loadRoles(dir, fsImpl = fs) {
  let files = [];
  try { files = fsImpl.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const def = normalizeRoleDef(JSON.parse(fsImpl.readFileSync(path.join(dir, f), 'utf8')));
      if (def && !out.some((d) => d.id === def.id)) out.push(def);
    } catch { /* skipped */ }
  }
  return out;
}

/**
 * A member's role: a preset id (its name, description, brief and writesCode may be overridden; the member popup
 * shows the preset's values and keeps only what differs) or an own role (a name, and a brief or a description).
 * → the cleaned role, or null.
 */
function roleValue(raw, presetIds = null) {
  if (!raw || typeof raw !== 'object') return null;
  const preset = typeof raw.preset === 'string' && ID_RE.test(raw.preset) && (!presetIds || presetIds.includes(raw.preset)) ? raw.preset : '';
  const name = str(raw.name, NAME_MAX);
  const description = str(raw.description, DESC_MAX);
  const brief = textBlock(raw.brief, BRIEF_MAX);
  if (!preset && !name) return null;
  return {
    ...(preset ? { preset } : {}), ...(name ? { name } : {}), ...(description ? { description } : {}), ...(brief ? { brief } : {}),
    ...(typeof raw.writesCode === 'boolean' && (preset || raw.writesCode === false) ? { writesCode: raw.writesCode } : {}),
  };
}

/** A member's model setting: a Claude alias or id the project's Boss model accepts, else ''. */
const memberModel = (v) => (typeof v === 'string' ? require('./projects.js').bossModelValue(v, 'claude') || '' : '');
/**
 * The model a member's desk starts with (`--model`): the member's own, else the project's Boss model, else null (the
 * default). With { fallback: true } (the desk hit an overload or a limit) the member's fallback model comes first.
 * @param {any} member @param {any} project @param {{ fallback?: boolean }} [opts]
 * @returns {string | null}
 */
function deskModel(member, project, { fallback = false } = {}) {
  return (fallback && member?.fallbackModel) || member?.model || (typeof project?.bossModel === 'string' && project.bossModel) || null;
}
/**
 * Does this terminal or stream text carry Claude Code's own overload or limit message? (a desk's fallback trigger)
 * Only an `API Error` that starts the text, a line or follows a ⎿/⏺/● marker (FB.plainText keeps each line break as a newline, so a line start survives; a word, quote, comment or diff marker right before it never counts) with a 529 or 429
 * status or an overloaded_error / rate_limit_error type, or the plan's usage-limit message. Prose that merely says
 * "overloaded" or prints "429" is not a hit.
 */
const API_ERROR_RE = /(?:^|\n|[\u23bf\u23fa\u25cf])[ \t\u23bf\u23fa\u25cf]*API Error(?::? \(?(?:Repeated )?(?:529|429)\b|[^\n]*\b(?:overloaded_error|rate_limit_error)\b)/;
const LIMIT_RE = /You've hit your [A-Za-z' -]{0,40}?limit|You've reached your [A-Za-z' -]{0,40}?limit|usage limit reached/i;
const isOverloadText = (text) => typeof text === 'string' && (API_ERROR_RE.test(text) || LIMIT_RE.test(text));
/** The GUI chat's picks after a live model plan: a successful set_model is the saved pick (a restart keeps it); a restart clears it so the new --model wins. */
function picksAfterModelPlan(picks, plan, model) {
  const rest = { ...(picks || {}) };
  if (plan === 'set-model' && model) return { ...rest, model };
  if (plan === 'restart') delete rest.model;
  return rest;
}

/**
 * One staff member, cleaned against what exists: projects and accounts that are gone are dropped (an unknown account
 * means "the project's account"). → the member, or null when it has no valid id, name or role.
 * @param {any} raw
 * @param {{ projectIds?: string[] | null, accountIds?: string[] | null, presetIds?: string[] | null, toolIds?: string[] | null, mailIds?: string[] | null }} [known]
 */
function normalizeMember(raw, { projectIds = null, accountIds = null, presetIds = null, toolIds = null, mailIds = null } = {}) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !STAFF_ID_RE.test(raw.id)) return null;
  const name = str(raw.name, NAME_MAX);
  const role = roleValue(raw.role, presetIds);
  if (!name || !role) return null;
  const department = str(raw.department, DEPT_MAX);
  const accountId = typeof raw.accountId === 'string' && raw.accountId && (!accountIds || accountIds.includes(raw.accountId)) ? raw.accountId : '';
  const projects = raw.projects === 'all' ? 'all'
    : [...new Set((Array.isArray(raw.projects) ? raw.projects : []).filter((id) => typeof id === 'string' && PROJECT_ID_RE.test(id) && (!projectIds || projectIds.includes(id))))];
  // v3.84 the member's own MCP tools: app-added servers its desks get whatever the project's scope says
  const tools = [...new Set((Array.isArray(raw.tools) ? raw.tools : []).filter((id) => typeof id === 'string' && TOOL_ID_RE.test(id) && (!toolIds || toolIds.includes(id))))].slice(0, 20);
  // v3.85 the mail accounts the member may read and draft from (src/mail: read only; sending is the person's)
  const mail = [...new Set((Array.isArray(raw.mail) ? raw.mail : []).filter((id) => typeof id === 'string' && /^m-[0-9a-f]{6,16}$/.test(id) && (!mailIds || mailIds.includes(id))))].slice(0, 10);
  // v3.1xx the member's own model and the one its desk falls back to on an overload or a limit: the project's Boss model
  // list (projects.js bossModelValue, loaded here on use: projects.js requires this file), else dropped
  const model = memberModel(raw.model);
  const fallbackModel = memberModel(raw.fallbackModel);
  return {
    id: raw.id, name, role, ...(department ? { department } : {}), ...(accountId ? { accountId } : {}),
    ...(model ? { model } : {}), ...(fallbackModel && fallbackModel !== model ? { fallbackModel } : {}),
    ...(Object.keys(packMap(raw.skillPacks)).length ? { skillPacks: packMap(raw.skillPacks) } : {}), ...(tools.length ? { tools } : {}), ...(raw.leanMcp === true ? { leanMcp: true } : {}), ...(mail.length ? { mail } : {}), projects,
    ...(Object.keys(personalDraft(raw.personal)).length ? { personal: personalDraft(raw.personal) } : {}),
    ...(sanitizeAvatar(raw.avatar) ? { avatar: sanitizeAvatar(raw.avatar) } : {}),
    ...permissionFields(raw, projects, projectIds),
  };
}

// ---------- per-member approval mode and tool limits (Office Team phase 2) ----------
// `approval` caps (or, for a confirmed 'full', raises) the permission level a member's desks run with; `deny` removes
// tool groups; `fullOk` lists the project ids the owner explicitly confirmed for 'full'. None of these restart a
// running desk (deskRestartNeeded ignores them): they apply on the desk's next start.
const APPROVALS = ['inherit', 'ask', 'edits', 'full'];
const DENY_GROUPS = ['bash', 'web', 'edit', 'mcp'];
/** The launch tool names each deny group removes (`--disallowedTools`). */
const DENY_TOOLS = { bash: ['Bash'], web: ['WebFetch', 'WebSearch'], edit: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'], mcp: [] };   // mcp is expanded per server (mcpDenyTools): no wildcard
const LEVEL_RANK = { ask: 0, edits: 1, full: 2 };
/** Unknown values are dropped; defaults (inherit, no limits, nothing confirmed) are not stored. @param {any} raw @param {string[] | 'all'} projects */
function permissionFields(raw, projects, projectIds = null) {
  const approval = APPROVALS.includes(raw.approval) && raw.approval !== 'inherit' ? raw.approval : '';
  const deny = DENY_GROUPS.filter((g) => Array.isArray(raw.deny) && raw.deny.includes(g));
  const fullOk = approval === 'full'
    ? [...new Set((Array.isArray(raw.fullOk) ? raw.fullOk : []).filter((id) => typeof id === 'string' && PROJECT_ID_RE.test(id) && (!projectIds || projectIds.includes(id)) && (projects === 'all' || projects.includes(id))))]
    : [];
  return { ...(approval ? { approval } : {}), ...(deny.length ? { deny } : {}), ...(fullOk.length ? { fullOk } : {}) };
}
/** A project's own level: Full access, Auto-approve (the manager answers prompts) or ask. @param {any} project */
const projectLevel = (project) => (project?.skipPermissions === true ? 'full' : project?.autoApprove === true ? 'edits' : 'ask');
/**
 * The level a member's desk runs with in a project: the stricter of the member's choice and the project's own level,
 * except that a member's 'full' applies only in a project whose id the owner confirmed (`fullOk`); an unconfirmed
 * 'full' is the same as 'inherit'. 'all' projects confirm nothing by themselves.
 * @param {any} member @param {'ask' | 'edits' | 'full'} level the project's own level @param {string} projectId
 * @returns {'ask' | 'edits' | 'full'}
 */
function effectiveApproval(member, level, projectId) {
  const a = member?.approval;
  if (a === 'full') return Array.isArray(member.fullOk) && member.fullOk.includes(projectId) ? 'full' : level;
  if (a === 'ask' || a === 'edits') return LEVEL_RANK[a] < LEVEL_RANK[level] ? a : level;
  return level;
}
/** One `mcp__<server>` entry per MCP server the desk loads, except the office and mail servers members need. @param {string[]} servers */
const mcpDenyTools = (servers, keep = ['agent-office', 'agent-office-mail']) => [...new Set((Array.isArray(servers) ? servers : []).filter((n) => typeof n === 'string' && /^[\w.-]{1,64}$/.test(n) && !keep.includes(n)).map((n) => `mcp__${n}`))];
/** `--disallowedTools` arguments for the member's tool limits, or []. @param {any} member */
function denyArgs(member, servers = []) {
  const tools = (Array.isArray(member?.deny) ? member.deny : []).flatMap((g) => (g === 'mcp' ? mcpDenyTools(servers) : DENY_TOOLS[g] || []));
  return tools.length ? ['--disallowedTools', ...new Set(tools)] : [];
}

// ---------- the personal workspace's settings before it exists (v3.88) ----------
// A member's personal workspace is a project (`staffOwner`) that is not in the PROJECTS list; its session settings are
// edited in the member's popup with the project popup's controls and save calls. Until the workspace is made, the two
// permission switches are kept on the member (`personal`), written by the project's own setters, and move to the
// project when it is created. Both are off unless the person turned them on.
const PERSONAL_PREFIX = 'personal:';
const DRAFT_ID = 'personal-draft';
/** The switches a member may carry for a workspace that is not made yet. @param {any} raw */
const personalDraft = (raw) => ({ ...(raw?.autoApprove === true ? { autoApprove: true } : {}), ...(raw?.skipPermissions === true ? { skipPermissions: true } : {}) });
/** 'personal:<staff id>' (a project-setting call for a member's personal workspace) → the staff id, else ''. */
const personalTarget = (id) => (typeof id === 'string' && id.startsWith(PERSONAL_PREFIX) && STAFF_ID_RE.test(id.slice(PERSONAL_PREFIX.length)) ? id.slice(PERSONAL_PREFIX.length) : '');
const withPersonal = ({ personal: _p, ...rest }, draft) => (Object.keys(draft).length ? { ...rest, personal: draft } : rest);
/**
 * Runs a project setter (`set(state, projectId)`, e.g. P.setProjectAutoApprove) on the member's draft, so the draft
 * gets the project's own validation. → the staff list (the same array when nothing changed or the member is unknown).
 * @param {any[]} staff @param {string} memberId @param {(state: any, projectId: string) => any} set
 */
function setPersonalDraft(staff, memberId, set) {
  const list = Array.isArray(staff) ? staff : [];
  const m = list.find((x) => x.id === memberId);
  if (!m) return staff;
  const before = { projects: [{ id: DRAFT_ID, ...personalDraft(m.personal) }] };
  const after = set(before, DRAFT_ID);
  if (!after || after === before) return staff;
  const draft = personalDraft(after.projects?.find((p) => p.id === DRAFT_ID));
  return list.map((x) => (x.id === memberId ? withPersonal(x, draft) : x));
}
/** The member's draft leaves the member (the workspace was made). → { staff, draft } */
function takePersonalDraft(staff, memberId) {
  const list = Array.isArray(staff) ? staff : [];
  const m = list.find((x) => x.id === memberId);
  const draft = personalDraft(m?.personal);
  return { staff: m?.personal ? list.map((x) => (x.id === memberId ? withPersonal(x, {}) : x)) : list, draft };
}
/**
 * Routes a project-setting call: a real project with that id always wins; only when no project has it does
 * 'personal:<staff id>' name the member's workspace (the project, or the member's draft while it is not made yet).
 * @param {any} state @param {string} id @param {(state: any, projectId: string) => any} set
 * @returns {{ next: any, id: string }} id: the project to restart, '' for a draft
 */
function routePersonalSetting(state, id, set) {
  const projects = Array.isArray(state?.projects) ? state.projects : [];
  const sid = projects.some((p) => p?.id === id) ? '' : personalTarget(id);
  if (!sid) return { next: set(state, id), id };
  const own = personalOf(projects, sid);
  if (own) return { next: set(state, own.id), id: own.id };
  const cur = state.staff || [];
  const staff = setPersonalDraft(cur, sid, set);
  return { next: staff === cur ? state : { ...state, staff }, id: '' };
}
/**
 * The workspace was made: the member's draft moves onto the project (with the project's own setters) and leaves the member.
 * @param {any} state @param {string} memberId @param {string} projectId
 * @param {{ autoApprove: Function, skipPermissions: Function }} setters (state, projectId, true) → state
 */
function applyPersonalDraft(state, memberId, projectId, setters) {
  const kept = takePersonalDraft(state.staff || [], memberId);
  let next = { ...state, staff: kept.staff };
  if (kept.draft.autoApprove) next = setters.autoApprove(next, projectId, true);
  if (kept.draft.skipPermissions) next = setters.skipPermissions(next, projectId, true);
  return next;
}
/**
 * The permission switches a member's desk runs with: the member's own choice (made in the member's popup: on the
 * personal workspace once it exists, else the draft kept on the member) first, the project's own switches after it.
 * A member's switch that is off means "not chosen" and leaves the project's switch in force.
 * @param {any} project @param {any} member @param {any[]} projects
 * @returns {{ skipPermissions: boolean, autoApprove: boolean }}
 */
function deskPermissions(project, member, projects) {
  const mine = (member && personalOf(projects, member.id)) || personalDraft(member?.personal);
  return { skipPermissions: mine.skipPermissions === true || project?.skipPermissions === true, autoApprove: mine.autoApprove === true || project?.autoApprove === true };
}
/** The project as a member's desk sees it (same object when nothing changes, or for the member's own workspace). */
function withMemberPermissions(project, member, projects) {
  if (!project || !member || project.staffOwner) return project;
  const d = deskPermissions(project, member, projects);
  // phase 2: the member's approval cap (or confirmed Full) on top
  const eff = effectiveApproval(member, projectLevel({ skipPermissions: d.skipPermissions, autoApprove: d.autoApprove }), project.id);
  d.skipPermissions = eff === 'full';
  d.autoApprove = eff === 'edits' && d.autoApprove;
  if (d.skipPermissions === (project.skipPermissions === true) && d.autoApprove === (project.autoApprove === true)) return project;
  const { skipPermissions: _s, autoApprove: _a, ...rest } = project;
  return { ...rest, ...(d.skipPermissions ? { skipPermissions: true } : {}), ...(d.autoApprove ? { autoApprove: true } : {}) };
}
/** What HQ reads next to the refusal `staff-not-allowed` (the reason code itself is unchanged). */
const NOT_ALLOWED_HINT = 'The member is not assigned to that project. The person can assign it in the member\'s settings (TEAM panel, edit the member, Projects); tell them so.';

// ---------- the person's role library (v3.84) ----------
// Roles the person made (the role wizard, or "save as a role" later) live in state.customRoles and are offered with
// the presets; members point at them like at a preset ({ preset: 'my-…' }). Their name is one string (both languages).

/** One custom role → a RoleDef with custom: true, or null. */
function normalizeCustomRole(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !CUSTOM_ID_RE.test(raw.id)) return null;
  const name = str(typeof raw.name === 'object' && raw.name ? raw.name.en || raw.name.tr : raw.name, NAME_MAX);
  const brief = textBlock(raw.brief, BRIEF_MAX);
  if (!name || !brief) return null;
  const description = str(typeof raw.description === 'object' && raw.description ? raw.description.en || raw.description.tr : raw.description, DESC_MAX);
  const short = str(typeof raw.short === 'object' && raw.short ? raw.short.en || raw.short.tr : raw.short, 8);
  const def = normalizeRoleDef({
    id: 'x', name, ...(short ? { short } : {}), department: raw.department, description, brief, skillPacks: raw.skillPacks, tools: raw.tools, writesCode: raw.writesCode,
  });
  return def && { ...def, id: raw.id, custom: true };
}
/** state.customRoles → the valid ones (unique ids, at most CUSTOM_MAX). */
function normalizeCustomRoles(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const r = normalizeCustomRole(raw);
    if (r && !out.some((x) => x.id === r.id) && out.length < CUSTOM_MAX) out.push(r);
  }
  return out;
}
/** What state.json keeps of a custom role (no `custom` flag, one-string texts). */
const customRoleFile = (r) => ({
  id: r.id, name: r.name.en, ...(r.short ? { short: r.short.en } : {}), ...(r.department ? { department: r.department } : {}),
  description: r.description.en, brief: r.brief, skillPacks: r.skillPacks, ...(r.tools ? { tools: r.tools } : {}), writesCode: r.writesCode,
});
/**
 * Adds or replaces a custom role (form.id kept when it is one of the list). → { roles, role } | { error: 'name' |
 * 'brief' | 'name-used' | 'too-many' }. Names are unique among custom roles and presets, ignoring case.
 */
function saveCustomRole(roles, form, presets = [], newId = () => `my-${Math.random().toString(16).slice(2, 12).padEnd(10, '0')}`) {
  const list = Array.isArray(roles) ? roles : [];
  const exists = typeof form?.id === 'string' && list.some((r) => r.id === form.id);
  let id = exists ? form.id : newId();
  for (let i = 0; !exists && i < 20 && list.some((r) => r.id === id); i++) id = newId();
  if (!str(form?.name, NAME_MAX)) return { error: 'name' };
  const role = normalizeCustomRole({ ...form, id });
  if (!role) return { error: 'brief' };
  const key = (s) => String(s).toLocaleLowerCase('tr');
  const taken = [...list.filter((r) => r.id !== id).map((r) => r.name.en), ...presets.flatMap((d) => [d.name.en, d.name.tr])];
  if (taken.some((n) => key(n) === key(role.name.en))) return { error: 'name-used' };
  if (!exists && list.length >= CUSTOM_MAX) return { error: 'too-many' };
  return { roles: exists ? list.map((r) => (r.id === id ? role : r)) : [...list, role], role };
}
/**
 * Removes a custom role; members that used it keep it as their own role (its name, description, brief and writesCode
 * copied onto them, their own changes on top), so nobody loses a role. → { roles, staff }
 */
function removeCustomRole(roles, staff, id) {
  const role = (Array.isArray(roles) ? roles : []).find((r) => r.id === id);
  const left = (Array.isArray(roles) ? roles : []).filter((r) => r.id !== id);
  if (!role) return { roles: left, staff: Array.isArray(staff) ? staff : [] };
  const members = (Array.isArray(staff) ? staff : []).map((m) => {
    if (m.role?.preset !== id) return m;
    const { preset: _p, ...own } = m.role;
    return { ...m, role: { name: role.name.en, description: role.description.en, brief: role.brief, ...(role.writesCode ? {} : { writesCode: false }), ...own } };
  });
  return { roles: left, staff: members };
}

/** state.staff → the valid members (at most STAFF_MAX, unique ids). */
function normalizeStaff(list, known = {}) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const m = normalizeMember(raw, known);
    if (m && !out.some((x) => x.id === m.id) && out.length < STAFF_MAX) out.push(m);
  }
  return out;
}

/** A new member's id. @param {() => string} [hex] */
const newStaffId = (hex = () => Math.random().toString(16).slice(2, 12).padEnd(10, '0')) => `s-${hex()}`;

/**
 * Adds or replaces a member (by id; a form without one gets a new id). → { staff, member } | { error: 'name' | 'role'
 * | 'too-many' | 'name-used' }. Names are unique, ignoring case.
 */
function saveMember(staff, form, known = {}, newId = newStaffId) {
  const list = Array.isArray(staff) ? staff : [];
  const exists = typeof form?.id === 'string' && list.some((m) => m.id === form.id);
  let id = exists ? form.id : newId();
  for (let i = 0; !exists && i < 20 && list.some((m) => m.id === id); i++) id = newId();   // a new id never takes an old one
  if (!exists && list.some((m) => m.id === id)) return { error: 'too-many' };
  if (!str(form?.name, NAME_MAX)) return { error: 'name' };
  // v3.88 the personal workspace's draft is written by the project setters only, never by the form
  const member = normalizeMember({ ...form, id, personal: exists ? list.find((m) => m.id === id)?.personal : undefined }, known);
  if (!member) return { error: 'role' };
  if (list.some((m) => m.id !== id && m.name.toLocaleLowerCase('tr') === member.name.toLocaleLowerCase('tr'))) return { error: 'name-used' };
  if (!exists && list.length >= STAFF_MAX) return { error: 'too-many' };
  return { staff: exists ? list.map((m) => (m.id === id ? member : m)) : [...list, member], member };
}
/**
 * Must a saved member's idle desks restart? Only when something a running desk was started with changed: the name and
 * role (the desk's role file and brief), skill packs, the account, MCP tools and mail (its servers) or the projects.
 * A department label (or the personal draft, set by the project setters) changes nothing a desk runs with.
 * @param {any} before the member as it was (undefined: a new member, no desks yet) @param {any} after the saved member
 */
function deskRestartNeeded(before, after) {
  if (!before || !after) return false;
  const pick = (m) => JSON.stringify([m.name, m.role, packMap(m.skillPacks), m.accountId || '', m.tools || [], m.leanMcp === true, m.mail || [], m.projects, m.model || '', m.fallbackModel || '']);
  return pick(before) !== pick(after);
}
/** An 'edits' desk in a project whose own level is Full starts in acceptEdits instead of bypass. @param {any} member @param {any} project */
const memberEditsArgs = (member, project) => (effectiveApproval(member, projectLevel(project), project?.id) === 'edits' && project?.skipPermissions === true ? ['--permission-mode', 'acceptEdits'] : []);
const removeMember = (staff, id) => (Array.isArray(staff) ? staff : []).filter((m) => m.id !== id);

/** A project removed from this machine leaves every member's list ('all' stays 'all'). */
const dropProject = (staff, projectId) => (Array.isArray(staff) ? staff : [])
  .map((m) => (Array.isArray(m.projects) && m.projects.includes(projectId) ? { ...m, projects: m.projects.filter((x) => x !== projectId) } : m));
/** A removed account: its members use their projects' accounts again. */
const dropAccount = (staff, accountId) => (Array.isArray(staff) ? staff : [])
  .map((m) => (m.accountId === accountId ? (({ accountId: _a, ...rest }) => rest)(m) : m));

/** May the member work on this project? */
/**
 * May this member work on this project? Its list ('all' or project ids). v3.83 amendment: given the project itself, a
 * personal workspace (`staffOwner`) is its owner's alone, whatever the lists say.
 * @param {any} member @param {string | { id: string, staffOwner?: string }} project a project or its id
 */
function mayWork(member, project) {
  const p = project && typeof project === 'object' ? project : null;
  if (p?.staffOwner) return Boolean(member) && p.staffOwner === member.id;
  const id = p ? p.id : project;
  return member?.projects === 'all' || (Array.isArray(member?.projects) && member.projects.includes(id));
}
/** v3.83 amendment: a member's personal workspace project, or null. */
const personalOf = (projects, memberId) => (Array.isArray(projects) ? projects : []).find((p) => p?.staffOwner === memberId) || null;

// ---------- desks (step 3) and HQ (step 4) ----------
// A desk is a staff member's tab in a project (tab.staffId): its own session, with the member's account and role.
// One project folder, one desk at work at a time (the lock), unless the project allows parallel work: then each desk
// works in its own git worktree under userData/work/<project>/<member> (never next to the project, never in Projects).

/** The member's role for the model (English), from its preset with its own words on top. */
function memberRole(member, defs) {
  const def = member?.role?.preset ? (defs || []).find((d) => d.id === member.role.preset) || null : null;
  return {
    name: member?.role?.name || def?.name?.en || '',
    description: member?.role?.description || def?.description?.en || '',
    brief: member?.role?.brief || def?.brief || '',
    writesCode: typeof member?.role?.writesCode === 'boolean' ? member.role.writesCode : def ? def.writesCode : true,
    skillPacks: def?.skillPacks || [],   // the preset's suggestion; what a desk gets is member.skillPacks on its project's
  };
}

/** Where a parallel desk works: its folder and branch (path joined by the caller's `join`, so tests run on any OS). */
const deskWorktree = (userData, projectId, staffId, join = path.join) => ({
  root: join(userData, 'work', projectId, staffId),
  branch: `agent-office/${staffId}`,
});

/**
 * v3.94 the worktree of this desk tab when it is the one the app makes for it (exactly userData/work/<project>/<member>),
 * else null: a tab without a worktree, or one whose recorded folder is anywhere else, is never the app's own.
 */
function appMadeWorktree(userData, projectId, tab) {
  const root = tab && typeof tab.staffId === 'string' && tab.staffId && tab.worktree && typeof tab.worktree.root === 'string' ? tab.worktree.root : '';
  if (!root || typeof userData !== 'string' || !userData || typeof projectId !== 'string' || !projectId) return null;
  const segment = (s) => !/[\\/]/.test(s) && s !== '.' && s !== '..';   // an id is one path segment
  if (!segment(projectId) || !segment(tab.staffId)) return null;
  return path.resolve(root) === path.resolve(deskWorktree(userData, projectId, tab.staffId).root) ? root : null;
}

/**
 * Must HQ's task for this desk wait (the lock)? A project that does not allow parallel work has one desk (or its main
 * tab) at work at a time: the desk waits while another of the project's tabs is busy. busyOf(ptyId) → boolean.
 * @param {{ parallel?: boolean, tabs?: any[] } } project @param {string} deskPty @param {string[]} ptyIds the project's ptys
 */
function deskWaits(project, deskPty, ptyIds, busyOf) {
  return Boolean(deskWaitsFor(project, deskPty, ptyIds, busyOf));
}
/** v3.126 the pty id of the tab the desk waits for (the first busy one), or '' (no wait, or a parallel project: each
 *  desk has its own worktree there, so HQ's desks never wait on each other or on the boss tab). */
function deskWaitsFor(project, deskPty, ptyIds, busyOf) {
  if (project?.parallel === true) return '';
  return ptyIds.find((id) => id !== deskPty && busyOf(id)) || '';
}

/**
 * v3.126 a keyed lock: lock(key, fn) runs fn after every earlier run with the same key has ended (resolved or not) and
 * returns its promise; runs with different keys go concurrently. Used so several HQ dispatches open their desks at the
 * same time while two never race on the same desk or the same repository's worktrees.
 */
function createKeyedLock() {
  const tails = new Map();
  return (key, fn) => {
    const run = (tails.get(key) || Promise.resolve()).then(() => fn());
    const tail = run.then(() => {}, () => {});
    tails.set(key, tail);
    tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return run;
  };
}

/** The role file a desk's session reads (AGENT_OFFICE_ROLE, plugin hooks/staff.ts). Never a token or a path outside. */
function deskRoleFile(member, defs, project, staff) {
  const r = memberRole(member, defs);
  const team = (Array.isArray(staff) ? staff : []).filter((m) => m.id !== member.id).slice(0, 20)
    .map((m) => ({ name: m.name, role: memberRole(m, defs).name }));
  return {
    format: 2, member: member.name, name: r.name, description: r.description, brief: r.brief, writesCode: r.writesCode,
    ...(member.department ? { department: member.department } : {}),
    project: { name: project.name, dir: project.dir }, team,
  };
}

/**
 * The manager's team roster (team mode, a project's own session; plugin hooks/staff.ts rosterText): one entry per member that
 * may work in `project` (at most ROSTER_MAX), each with the path of its own brief file (a deskRoleFile, written by the caller
 * to `files`). Paths are joined by `join` so tests run on any OS. Names and roles are user data: the plugin sanitizes them.
 * -> { format: 1, members: [{ name, role, writesCode, skillPacks, file }], files: [{ path, data }] }
 */
const ROSTER_MAX = 20;
// Which files in the desk-role folder are stale: member-<project>-<staff>.json and roster-<project>.json of a project or
// staff member that no longer exists (or of `currentId`'s own members, which are rewritten). Other names are never touched.
function staleRosterFiles(names, keep, projectIds, staffIds, currentId) {
  const out = [];
  for (const name of names) {
    if (keep.has(name)) continue;
    const mem = /^member-(.+)-(s-[0-9a-f]{6,16})\.json$/.exec(name);
    const ros = /^roster-(.+)\.json$/.exec(name);
    const stale = mem ? !projectIds.has(mem[1]) || !staffIds.has(mem[2]) || mem[1] === String(currentId) : ros ? !projectIds.has(ros[1]) : false;
    if (stale) out.push(name);
  }
  return out;
}

/** The member-<project>-*.json and roster-<project>.json names of one project (to drop when nobody may work there). */
const projectRosterFiles = (names, projectId) => (Array.isArray(names) ? names : []).filter((n) => {
  const mem = /^member-(.+)-(s-[0-9a-f]{6,16})\.json$/.exec(n);
  return n === `roster-${projectId}.json` || Boolean(mem && mem[1] === String(projectId));
});

function teamRoster(staff, defs, project, roleDir, join = path.join) {
  const members = [];
  const files = [];
  for (const m of (Array.isArray(staff) ? staff : [])) {
    if (members.length >= ROSTER_MAX) break;
    if (!mayWork(m, project)) continue;
    const r = memberRole(m, defs);
    const own = packMap(m.skillPacks);
    const packs = [...new Set([...r.skillPacks.filter((id) => own[id] !== false), ...Object.keys(own).filter((id) => own[id])])];
    const file = join(roleDir, `member-${project.id}-${m.id}.json`);
    files.push({ path: file, data: deskRoleFile(m, defs, project, staff) });
    members.push({ name: m.name, role: r.name, writesCode: r.writesCode, skillPacks: packs, file });
  }
  return { format: 1, members, files };
}

/**
 * HQ's view of the team (office_machines, team mode only): each member's role, department, the projects it may work
 * on (names) and its desks with their state. deskState(projectId, staffId) → 'busy' | 'idle' | 'none'.
 */
function machineStaff(staff, defs, projects, deskState) {
  return (Array.isArray(staff) ? staff : []).map((m) => {
    const r = memberRole(m, defs);
    const allowed = projects.filter((p) => mayWork(m, p));
    const own = personalOf(projects, m.id);
    const desks = allowed.map((p) => ({ project: p.name, state: deskState(p.id, m.id) })).filter((d) => d.state !== 'none');
    return {
      name: m.name, role: r.name, ...(r.description ? { description: r.description } : {}), ...(m.department ? { department: m.department } : {}),
      writesCode: r.writesCode, projects: m.projects === 'all' ? 'all' : allowed.filter((p) => p !== own).map((p) => p.name),
      ...(own ? { personal: own.name } : {}), desks,
      busy: desks.some((d) => d.state === 'busy'),
    };
  });
}

/** A member by id or by name (case and Turkish dotted/dotless i ignored), or null. */
function findMember(staff, key) {
  const k = String(key || '').trim().toLocaleLowerCase('tr');
  if (!k) return null;
  return (Array.isArray(staff) ? staff : []).find((m) => m.id === key || m.name.toLocaleLowerCase('tr') === k) || null;
}

/** True when a task for `member` on `project` cannot go to that member's own desk (not assigned there); another member's personal workspace (staffOwner) is never a fallback: it stays refused. */
const routesToBoss = (member, project) => !project?.staffOwner && !mayWork(member, project);

/** How well an assigned member's role matches the named member's role: 3 same preset, 2 same role name, 1 one name contains the other, 0 none. */
function roleMatchScore(named, cand, defs) {
  const a = memberRole(named, defs), b = memberRole(cand, defs);
  if (named?.role?.preset && named.role.preset === cand?.role?.preset) return 3;
  const x = a.name.trim().toLocaleLowerCase('tr'), y = b.name.trim().toLocaleLowerCase('tr');
  if (!x || !y) return 0;
  if (x === y) return 2;
  return x.includes(y) || y.includes(x) ? 1 : 0;
}

/**
 * Where a task for `member` on `project` goes. { mode: 'own' } the member is assigned (or the project is a personal
 * workspace: the caller's own checks decide); { mode: 'reassign', member } the member is not assigned but the project
 * has assigned members: the one whose role fits best (first assigned member on a tie or no match); { mode: 'boss' }
 * nobody is assigned: the project's boss takes it.
 */
function routeMember(member, project, staff, defs) {
  if (!routesToBoss(member, project)) return { mode: 'own' };
  const assigned = (Array.isArray(staff) ? staff : []).filter((m) => m.id !== member?.id && mayWork(m, project));
  if (!assigned.length) return { mode: 'boss' };
  let best = assigned[0], top = -1;
  for (const m of assigned) { const sc = roleMatchScore(member, m, defs); if (sc > top) { best = m; top = sc; } }
  return { mode: 'reassign', member: best };
}

module.exports = {
  routesToBoss, routeMember, roleMatchScore,
  personalDraft, deskPermissions, deskModel, isOverloadText, picksAfterModelPlan, withMemberPermissions, personalTarget, setPersonalDraft, takePersonalDraft, routePersonalSetting, applyPersonalDraft, NOT_ALLOWED_HINT,
  STAFF_MAX, DEPARTMENTS, packMap, normalizeCustomRole, normalizeCustomRoles, customRoleFile, saveCustomRole, removeCustomRole, normalizeRoleDef, loadRoles, roleValue, normalizeMember, normalizeStaff, newStaffId, saveMember, deskRestartNeeded, APPROVALS, DENY_GROUPS, effectiveApproval, projectLevel, denyArgs, mcpDenyTools, memberEditsArgs, removeMember,
  dropProject, dropAccount, mayWork, personalOf, memberRole, deskWorktree, appMadeWorktree, deskWaits, deskWaitsFor, createKeyedLock, deskRoleFile, teamRoster, staleRosterFiles, projectRosterFiles, ROSTER_MAX, machineStaff, findMember,
};
