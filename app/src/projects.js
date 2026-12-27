// Project list: pure state functions (no Electron; tested with node --test).
// State: { projects: Project[], accounts: Account[], activeId: string | null } (see CONTRACT.md).
const path = require('path');
const crypto = require('crypto');
const ECO = require('./economy.js');
const MG = require('./mcp-guard.js');
const BG = require('./budget.js');
const { DEFAULT_ID, normalizeAccounts, SAVINGS_LEVELS, SAVINGS_DEFAULT, AGENT_MODEL_DEFAULT } = require('./accounts.js');
const { withSkillPacks, withSubagentPacks } = require('./skill-packs.js');
const { withDelegates, delegatesValue } = require('./delegate.js');
const HQ = require('./hq.js');
const PG = require('./group-colors.js');
const PIN = require('./pins.js');
const ROUT = require('./routines.js');
const { customRoleFile } = require('./staff.js');

// v3.46 HQ: its folder (userData/hq) is set by main at startup; 'hq' is never in state.projects.
let hqDir = '';
const setHqDir = (dir) => { hqDir = String(dir || ''); };
/** The named seam: the HQ as a frozen project-like object (resolvePty('hq')), or null before main set its folder. */
const hqProject = (state) => (hqDir ? HQ.hqProject(state?.hq, hqDir) : null);
const isHqId = (id) => id === HQ.HQ_ID;

const newId = () => crypto.randomBytes(6).toString('hex');
const projectName = (dir) => path.basename(dir);
// A saved display name that is still valid (one line, 1-NAME_MAX chars); anything else falls back to the folder name.
const savedName = (n) => { const c = cleanName(n); return c && c.length <= NAME_MAX ? c : ''; };

// Cleans what was read from state.json; the old single-project version's `lastProject` becomes the first project.
function normalizeState(raw, { id = newId } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const accounts = normalizeAccounts(r.accounts);
  const known = new Set(accounts.map((a) => a.id));
  const seen = new Set();
  const projects = [];
  for (const p of Array.isArray(r.projects) ? r.projects : []) {
    if (!p || typeof p.dir !== 'string' || !p.dir || seen.has(p.dir)) continue;
    seen.add(p.dir);
    const accountId = known.has(p.accountId) ? p.accountId : DEFAULT_ID;
    // v3.56 delegates: account ids this project may delegate to — known accounts, never the project's own.
    const knownDelegates = new Set([...known].filter((x) => x !== accountId));
    // explicit single-variant type: without it the many conditional spreads below make a union TS can't represent (TS2590)
    /** @type {{ delegates?: string[] }} */
    const delegatesField = withDelegates(p.delegates, knownDelegates);
    /** @type {{ group?: string }} */
    const groupField = withGroup(p.group);   // v3.86 (typed like delegatesField: TS2590)
    /** @type {{ fallbackModel?: string, limitModel?: string }} */
    const limitFields = { ...withFallbackModel(p.fallbackModel, withHome(p.homeAccount, known, accountId).homeAccount), ...withLimitModel(p.limitModel) };   // v3.111 (typed: TS2590)
    // v3.133 economy override ('on' | 'off'; absent = the global switch) and token budget (typed: TS2590)
    const budget = BG.normalizeBudget(p.budget);
    /** @type {{ economy?: string, budget?: any }} */
    const ecoFields = { ...ECO.withEconomy(p.economy), ...(budget ? { budget } : {}) };
    projects.push({
      id: typeof p.id === 'string' && p.id ? p.id : id(),
      dir: p.dir,
      name: savedName(p.name) || projectName(p.dir),   // a rename (v3.200) is kept; the folder name is only the default
      ...(p.mainClosed === true ? { mainClosed: true } : {}),   // v3.217 the person closed tab 1
      accountId,
      ...(Number.isFinite(p.addedAt) ? { addedAt: p.addedAt } : {}), // v3.13; projects from before have none
      ...withManager(p.manager),
      ...withBossModel(p.bossModel),
      ...withAgentModel(p.agentModel),
      ...withContextCap(p.contextCap),
      ...withSavings(p.savings),
      ...withEngine(p.engine),
      ...withProjectFiles(p.projectFiles),
      ...(p.parallel === true ? { parallel: true } : {}),   // v3.83 several desks may change the folder at once (own copies)
      // v3.83 amendment: a staff member's personal workspace (tasks outside any project): only that member works here
      ...(typeof p.staffOwner === 'string' && /^s-[0-9a-f]{6,16}$/.test(p.staffOwner) ? { staffOwner: p.staffOwner } : {}),
      ...(p.appMade === true ? { appMade: true } : {}),   // v3.83 fix: a personal workspace whose folder the app itself created (only that one is trusted)
      ...groupField,   // v3.86 the PROJECTS list's group (src/project-groups.mjs draws it)
      ...withAutoApprove(p.autoApprove),
      ...(Array.isArray(p.mcpOnly) ? { mcpOnly: MG.normalizeOnly(p.mcpOnly) } : {}),   // MCP guard: only these servers (absent = all, as before)
      ...(p.shareMcp === true ? { shareMcp: true } : {}),   // v3.128 the project's opt-in to the office MCP share
      ...ecoFields,   // v3.133
      ...withSkipPermissions(p.skipPermissions),
      ...(typeof p.autoDevelop === 'boolean' ? { autoDevelop: p.autoDevelop } : {}),   // teammate action items: an explicit choice only
      ...withSkillPacks(p.skillPacks), // v3.45 per-project skill pack overrides
      ...(/** @type {any} */ (withSubagentPacks(p.subagentPacks))), // sub-agent skill packs of the boss (absent = same as boss)
      ...withBackup(p.backupAccount, known),
      ...withHome(p.homeAccount, known, accountId),
      ...limitFields,   // v3.111
      ...delegatesField, // v3.56
      ...(isStr(p.sessionId) && SID_RE.test(p.sessionId) ? { sessionId: p.sessionId } : {}),   // the main tab's conversation
      ...withTabs(normalizeTabs(p.tabs)),
    });
  }
  if (!projects.length && typeof r.lastProject === 'string' && r.lastProject) {
    projects.push({ id: id(), dir: r.lastProject, name: projectName(r.lastProject), accountId: DEFAULT_ID });
  }
  const activeId = projects.some((p) => p.id === r.activeId) ? r.activeId : (projects[0]?.id ?? null);
  const gc = PG.pruneGroupColors({ projects, remoteGroups: cleanRemoteGroups(r.remoteGroups), groupColors: PG.cleanGroupColors(r.groupColors) }).groupColors;   // v3.182
  const rg = cleanRemoteGroups(r.remoteGroups);   // v3.183
  const pinned = PIN.prunePinned({ projects, pinned: r.pinned }).pinned;
  const sessionPins = PIN.pruneSessionPins({ projects, sessionPins: r.sessionPins }).sessionPins;
  return { projects, accounts, activeId, ...(pinned ? { pinned } : {}), ...(sessionPins ? { sessionPins } : {}), ...(rg && Object.keys(rg).length ? { remoteGroups: rg } : {}), ...(gc && Object.keys(gc).length ? { groupColors: gc } : {}) };
}

// --- v3.86 project groups: a name the person gives, one line, ≤ 40 characters (the same rule as project-groups.mjs)
// eslint-disable-next-line no-control-regex
const cleanGroup = (g) => (typeof g === 'string' ? g.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) : '');
const withGroup = (g) => (cleanGroup(g) ? { group: cleanGroup(g) } : {});
/** v3.183 a cleaned remoteGroups map: `<machine id>:<remote project id>` (the HQ remote key, never a display name) -> group name. */
const REMOTE_KEY = /^[0-9a-f]{16,128}:[A-Za-z0-9_.-]{1,64}$/;
function cleanRemoteGroups(raw) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) if (REMOTE_KEY.test(k) && cleanGroup(v)) out[k] = cleanGroup(v);
  return out;
}
/** v3.183 a remote project (by its remote key) put into a group ('' or not a name: ungrouped). Invalid keys change nothing. */
function setRemoteGroup(state, key, group) {
  if (typeof key !== 'string' || !REMOTE_KEY.test(key)) return state;
  const g = cleanGroup(group);
  const { remoteGroups: _old, ...rest } = state;
  const next = { ...cleanRemoteGroups(state.remoteGroups) };
  if (g) next[key] = g; else delete next[key];
  return PG.pruneGroupColors({ ...rest, ...(Object.keys(next).length ? { remoteGroups: next } : {}) });
}
/** v3.183 state without the remote group memberships of ONE machine (`pub`), run only when that machine is forgotten; the same object when it had none. */
function dropMachineGroups(state, pub) {
  const cur = cleanRemoteGroups(state.remoteGroups);
  const next = Object.fromEntries(Object.entries(cur).filter(([k]) => k.slice(0, k.indexOf(':')) !== pub));
  if (Object.keys(next).length === Object.keys(cur).length) return state;
  const { remoteGroups: _old, ...rest } = state;
  return PG.pruneGroupColors({ ...rest, ...(Object.keys(next).length ? { remoteGroups: next } : {}) });
}
/** The project's group set ('' or anything not a name: no group). */
function setGroup(state, id, group) {
  const g = cleanGroup(group);
  return PG.pruneGroupColors({ ...state, projects: state.projects.map((p) => {
    if (p.id !== id) return p;
    const { group: _old, ...rest } = p;
    return g ? { ...rest, group: g } : rest;
  }) });
}

/** v3.142 the projects in the given id order (the named ones fill their own slots in that order; the others stay where they are; unknown ids are ignored). */
function reorderProjects(state, ids) {
  const rank = new Map((Array.isArray(ids) ? ids : []).map((id, i) => [id, i]));
  const named = state.projects.filter((p) => rank.has(p.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
  let i = 0;
  return { ...state, projects: state.projects.map((p) => (rank.has(p.id) ? named[i++] : p)) };   // the others (HQ) keep their place
}
/** v3.200 a project's display name: one trimmed line, 1 to 80 characters ('' when the input is not usable). Never the folder. */
const NAME_MAX = 80;
// eslint-disable-next-line no-control-regex
const cleanName = (n) => (typeof n === 'string' ? n.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '');
/** True when another project already has this display name (trimmed, case and Turkish letters ignored). */
function nameTaken(state, id, name) {
  const key = (s) => cleanName(s).toLocaleLowerCase('tr');
  const k = key(name);
  return state.projects.some((p) => p.id !== id && key(p.name) === k);
}
/** Renames the project's label only (dir and id stay); an empty, too long, unknown or already used name returns the same state. */
function renameProject(state, id, name) {
  const n = cleanName(name);
  if (!n || n.length > NAME_MAX || !state.projects.some((p) => p.id === id)) return state;
  if (nameTaken(state, id, n)) return state;
  return { ...state, projects: state.projects.map((p) => (p.id === id ? { ...p, name: n } : p)) };
}

/** v3.142 every project in group `from` (case and Turkish letters ignored) moves to group `to` ('' = no group: ungroup). */
function renameGroup(state, from, to) {
  const key = (g) => cleanGroup(g).toLocaleLowerCase('tr');
  const k = key(from);
  if (!k) return state;
  const g = cleanGroup(to);
  const rg = Object.fromEntries(Object.entries(cleanRemoteGroups(state.remoteGroups)).flatMap(([rk, v]) => (key(v) !== k ? [[rk, v]] : g ? [[rk, g]] : [])));   // v3.183 remote members move along
  const { remoteGroups: _oldRg, ...base } = state;
  return PG.pruneGroupColors(PG.moveGroupColor({ ...base, ...(Object.keys(rg).length ? { remoteGroups: rg } : {}), projects: state.projects.map((p) => {
    if (key(p.group) !== k) return p;
    const { group: _old, ...rest } = p;
    return g ? { ...rest, group: g } : rest;
  }) }, from, g));
}

// --- tabs (contract v3.0)
// Project.tabs holds only extra tabs; the first tab (main terminal) is implicit, counts as number 1 and cannot be closed.
// Tab = { n: number (≥ 2), dir?: string, worktree?: { root, repo, branch } }
// Without dir the tab runs in the project folder; with worktree the tab is in a folder created by `git worktree add`.
const MAIN_TAB = 1;
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/;
const isObj = (o) => Boolean(o) && typeof o === 'object';
const isStr = (s) => typeof s === 'string' && s.length > 0;

// Cleans the tabs from state.json: invalid and duplicate numbers are dropped, order is kept.
function normalizeTabs(list) {
  const out = [];
  const seen = new Set();
  for (const t of Array.isArray(list) ? list : []) {
    if (!isObj(t) || !Number.isInteger(t.n) || t.n <= MAIN_TAB || seen.has(t.n)) continue;
    if (t.shell === true && !(isStr(t.dir) && t.dir)) continue; // a shell tab needs its folder: never turn into a Claude tab
    seen.add(t.n);
    const tab = { n: t.n };
    // v3.83 a desk: a staff member's tab (src/staff.js); sessionId = the conversation it continues
    if (isStr(t.staffId) && /^s-[0-9a-f]{6,16}$/.test(t.staffId) && t.shell !== true) tab.staffId = t.staffId;
    // the conversation a Claude tab continues after a restart or an update (every non-shell tab, not only desks)
    if (t.shell !== true && isStr(t.sessionId) && /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(t.sessionId)) tab.sessionId = t.sessionId;
    const w = t.worktree;
    if (isStr(t.dir) && isObj(w) && isStr(w.root) && isStr(w.repo) && isStr(w.branch)) {
      tab.dir = t.dir;
      tab.worktree = { root: w.root, repo: w.repo, branch: w.branch };
    } else if (t.shell === true && isStr(t.dir) && t.dir) { // a plain terminal tab (contract v3.42): the shell, no engine
      tab.dir = t.dir;
      tab.shell = true;
    }
    out.push(tab);
  }
  return out;
}
// a project without tabs stays as before (the tabs field is never written)
const withTabs = (tabs) => (tabs.length ? { tabs } : {});
const tabsOf = (project) => (Array.isArray(project?.tabs) ? project.tabs : []);

// pty id: main tab projectId, extra tab `<projectId>:<n>`. Login ptys are `login:<account>` (no clash).
const tabPtyId = (projectId, n = MAIN_TAB) => (n === MAIN_TAB ? projectId : `${projectId}:${n}`);
/** pty id → { projectId, n } (main tab n = 1); a login pty or invalid id → null. */
const TC = require('./team-chat.js');
const TA = require('./team-account.js');
let teamRoot = '';
/** Folder holding the member chat lines' working folders (userData/team); set once by main. */
const setTeamRoot = (dir) => { teamRoot = typeof dir === 'string' ? dir : ''; };
/** Project id of a pty id (a tab id `<project>:<n>` or a project's main id); null for a team line, login or unknown id. */
const projectIdOfPty = (id) => parsePtyId(id)?.projectId ?? null;
function parsePtyId(id) {
  if (!isStr(id) || id.startsWith('login:') || TC.isTeamLineId(id)) return null;   // a member chat line is not a project tab id
  const m = /^(.+):(\d+)$/.exec(id);
  if (!m) return { projectId: id, n: MAIN_TAB };
  const n = Number(m[2]);
  return n > MAIN_TAB ? { projectId: m[1], n } : null;
}
/** The project's engine pty ids (main tab first); plain terminal tabs are left out: no restart, sleep or account logic applies to a shell. */
const ptyIdsOf = (project) => [project.id, ...tabsOf(project).filter((t) => !t.shell).map((t) => tabPtyId(project.id, t.n))];
/** Every pty id of the project, plain terminal tabs included (starting at launch, killing on removal). */
const allPtyIdsOf = (project) => [project.id, ...tabsOf(project).map((t) => tabPtyId(project.id, t.n))];
/** The folder the tab runs in. */
const tabDir = (project, tab) => tab?.dir || project.dir;
/** v3.83 the account a desk's member has of its own (one the app still knows), else ''. */
function ownAccountOf(_state, _tab) {
  // a desk works INSIDE a project, so it always uses the project's account and moves with it at the usage limit
  // (the same code path as the project's own tabs); a member's own accountId no longer applies to desks
  return '';
}
/**
 * v3.83 fix: does this tab run on its project's account and so move with it (backup account v3.17, an account change
 * v3.16)? Every tab does, except a desk whose member has an account of its own: that desk stays on the member's
 * account whatever the project does, also while the two happen to be the same account.
 */
function followsProjectAccount(state, id) {
  const r = parsePtyId(id);
  const project = r && findProject(state, r.projectId);
  if (!project || r.n === MAIN_TAB) return true;
  return !ownAccountOf(state, tabsOf(project).find((t) => t.n === r.n));
}
/** Project and tab from a pty id (tab is null for the main tab); unknown → null. */
function resolvePty(state, id) {
  if (TC.isTeamLineId(id)) {   // Office Team member chat line: synthetic project, no tab
    const member = teamRoot && Array.isArray(state.staff) ? state.staff.find((m) => m.id === TC.staffIdOf(id)) : null;
    const project = member ? TC.teamLineProject(member, teamRoot, { lineAccountId: TA.lineAccountOf(state, member.id) }) : null;
    return project ? { project, tab: null, dir: project.dir } : null;
  }
  if (isHqId(id)) { const hq = hqProject(state); return hq ? { project: hq, tab: null, dir: hq.dir } : null; }
  const r = parsePtyId(id);
  const project = r && findProject(state, r.projectId);
  if (!project) return null;
  if (r.n === MAIN_TAB) return { project, tab: null, dir: project.dir };
  const tab = tabsOf(project).find((t) => t.n === r.n);
  if (!tab) return null;
  // v3.83 a desk whose member has an account of its own runs under that account: everything that resolves the tab
  // (launch, pid file, transcript, sleep, typing) sees the project with the member's accountId. The member's skill
  // packs ({ id: on }) go on top of the project's own setting the same way, and its own MCP tools ride along.
  const member = tab.staffId && Array.isArray(state.staff) ? state.staff.find((m) => m.id === tab.staffId) : null;
  const own = ownAccountOf(state, tab);
  const packs = member?.skillPacks && typeof member.skillPacks === 'object' && !Array.isArray(member.skillPacks) && Object.keys(member.skillPacks).length ? member.skillPacks : null;
  let seen = project;
  if (own && own !== project.accountId) seen = { ...seen, accountId: own };
  // v3.111 the second model belongs to the project's account move: a desk on its own account (which does not follow
  // the project, followsProjectAccount) keeps its own model
  if (own && seen.fallbackModel !== undefined) { const { fallbackModel: _, ...rest } = seen; seen = rest; }
  if (packs) seen = { ...seen, skillPacks: { ...(seen.skillPacks || {}), ...packs }, staffPacksOn: Object.keys(packs).filter((k) => packs[k] === true) };
  // v3.84 the member's own MCP tools (server ids), read by startPty (MS.withTools); never written to state
  if (Array.isArray(member?.tools) && member.tools.length) seen = { ...seen, staffTools: member.tools };
  // the member's opt-in to strict MCP (only its selected tools; no account servers or claude.ai connectors)
  if (member?.leanMcp === true) seen = { ...seen, staffLeanMcp: true };
  return { project: seen, tab, dir: tabDir(project, tab) };
}

/**
  * New tab number: the one after the largest. If taken(n) returns true (e.g. the worktree folder or branch
  * already exists) it moves on to the next; at most 100 tries.
 * @param {{ tabs?: { n: number }[] } | null} project
 * @param {(n: number) => boolean} [taken]
 */
function nextTabNumber(project, taken = (_n) => false) {
  let n = Math.max(MAIN_TAB, ...tabsOf(project).map((t) => t.n)) + 1;
  for (let i = 0; i < 100 && taken(n); i++) n++;
  return n;
}

// Worktree naming: a `<repo>-wt-<n>` folder next to the repo, branch `agent-office/<n>`.
// If the project is a subfolder of the repo, the tab runs in the same subfolder inside the worktree.
const worktreeRoot = (repo, n) => path.join(path.dirname(repo), `${path.basename(repo)}-wt-${n}`);
const worktreeBranch = (n) => `agent-office/${n}`;
/** The worktree counterpart of projectDir if it is inside the repo; otherwise the worktree root. */
function worktreeDir(repo, root, projectDir) {
  const rel = path.relative(repo, projectDir);
  return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? root : path.join(root, rel);
}

function addTab(state, projectId, tab) {
  const p = findProject(state, projectId);
  if (!p || !Number.isInteger(tab?.n) || tab.n <= MAIN_TAB || tabsOf(p).some((t) => t.n === tab.n)) return state;
  return { ...state, projects: state.projects.map((x) => (x.id === projectId ? { ...x, tabs: [...tabsOf(x), tab] } : x)) };
}
// The main tab cannot be removed; when the last extra tab goes, the tabs field is deleted.
function removeTab(state, projectId, n) {
  const p = findProject(state, projectId);
  if (!p || !tabsOf(p).some((t) => t.n === n)) return state;
  return {
    ...state,
    projects: state.projects.map((x) => {
      if (x.id !== projectId) return x;
      const { tabs, ...rest } = x;
      return { ...rest, ...withTabs(tabsOf(x).filter((t) => t.n !== n)) };
    }),
  };
}

/**
  * Session name → project name. The plugin names a session after its folder (basename); if a worktree tab's
  * folder has another name (`<repo>-wt-<n>`), those sessions count toward its project. A name that clashes
  * with a project's own name is not mapped (that name belongs to that project).
 */
function sessionAliases(projects) {
  const names = new Set(projects.map((p) => p.name));
  const out = {};
  for (const p of projects) {
    for (const t of tabsOf(p)) {
      if (t.shell) continue; // a plain terminal runs no session
      const name = path.basename(tabDir(p, t));
      if (name && !names.has(name) && !(name in out)) out[name] = p.name;
    }
  }
  return out;
}

/**
  * Where the projects live (contract v3.5): { dir, name } for every project folder and every worktree tab's folder,
  * so readOffice can place a path some session works in under the project that holds it.
 */
function projectPlaces(projects) {
  const out = [];
  for (const p of projects) {
    out.push({ dir: p.dir, name: p.name });
    for (const t of tabsOf(p)) if (t.dir && t.dir !== p.dir) out.push({ dir: t.dir, name: p.name });
  }
  return out;
}

const findProject = (state, id) => state.projects.find((p) => p.id === id) || null;
const findByDir = (state, dir) => state.projects.find((p) => p.dir === dir) || null;

// If the folder is in the list it is only activated; otherwise it is added and activated.
function addProject(state, dir, { id = newId, accountId = DEFAULT_ID, now = Date.now, skipPermissions = false } = {}) {
  const old = findByDir(state, dir);
  if (old) return { state: { ...state, activeId: old.id }, project: old, isNew: false };
  const acc = state.accounts.some((a) => a.id === accountId) ? accountId : DEFAULT_ID;
  const project = { id: id(), dir, name: projectName(dir), accountId: acc, addedAt: now(), ...withSkipPermissions(skipPermissions) };
  return { state: { ...state, projects: [...state.projects, project], activeId: project.id }, project, isNew: true };
}

// If the active project is deleted, its neighbor (the next one, else the previous) takes its place.
/** Whether the user may delete this project row: not HQ, not a staff member's personal workspace, not a remote row. */
function isRemovable(p) {
  return Boolean(p) && !p.hq && !p.staffOwner && !p.remote && !p.key;
}

function removeProject(state, id) {
  const i = state.projects.findIndex((p) => p.id === id);
  if (i < 0) return state;
  const projects = state.projects.filter((p) => p.id !== id);
  let activeId = state.activeId;
  if (activeId === id) activeId = (projects[i] || projects[i - 1])?.id ?? null;
  return PIN.pruneSessionPins(PIN.prunePinned(PG.pruneGroupColors({ ...state, projects, activeId })));
}

function setActive(state, id) {
  if (isHqId(id) || HQ.parseRemoteKey(id)) return state;   // HQ and remote rows are selected in the window only
  return findProject(state, id) ? { ...state, activeId: id } : state;
}

// A change made by the user: the project stays on that account (any automatic move's home is forgotten, v3.17).
function setProjectAccount(state, id, accountId) {
  if (!state.accounts.some((a) => a.id === accountId)) return state;
  return { ...state, projects: state.projects.map((p) => {
    if (p.id !== id) return p;
    const { homeAccount: _, ...rest } = p;
    return { ...rest, accountId };
  }) };
}

// --- per-project manager mode (contract v3.10)
// Project.manager: true = the boss delegates (manager mode), false = it does the work itself; absent = the global
// setting (state.manager). A project on the global setting never has the field written.
const withManager = (v) => (typeof v === 'boolean' ? { manager: v } : {});

/** value: true | false | null (null: back to the global setting). Same state when nothing changes. */
function setProjectManager(state, id, value) {
  const p = findProject(state, id);
  const v = typeof value === 'boolean' ? value : null;
  if (!p || (p.manager ?? null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { manager: _, ...rest } = x;
    return v === null ? rest : { ...rest, manager: v };
  }) };
}

/** Per-project Claude in Chrome (--chrome): true | false | null (null: back to the app-wide setting). Same state when nothing changes. */
function setProjectChrome(state, id, value) {
  const p = findProject(state, id);
  const v = typeof value === 'boolean' ? value : null;
  if (!p || (p.chrome ?? null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { chrome: _, ...rest } = x;
    return v === null ? rest : { ...rest, chrome: v };
  }) };
}

/** Do this project's Claude sessions start with Claude in Chrome? Its own setting, else the app-wide one (on by default); Claude engine only. */
const chromeOf = (state, project) => engineOf(project) === 'claude' && (typeof project?.chrome === 'boolean' ? project.chrome : state.chrome !== false);

/** `--chrome` for every interactive Claude session of the project (terminal, Studio chat, HQ, desk, manager) when on; nothing when off, so the CLI's own default applies. */
const chromeArgs = (state, project) => (chromeOf(state, project) ? ['--chrome'] : []);

/** Does this project's boss delegate? Its own setting, else the global one (on by default). */
const managerOf = (state, project) => (typeof project?.manager === 'boolean' ? project.manager : state.manager !== false);

// --- per-project boss model (contract v3.27, per engine v3.36)
// Project.bossModel is the model of the project's MAIN session (every tab of the project), validated against the
// project's engine: Claude's aliases 'sonnet' | 'opus' | 'haiku' (`--model <alias>`), Antigravity's tiers 'flash' | 'pro'
// (`--model <slug>`), Command Code's full model ids (`-m <id>`). Absent = Auto: the program's own default. Never
// written for Auto; a value that doesn't fit the engine counts as Auto (switching back finds it again).
// src/engine-caps.mjs BOSS_MODEL_CHOICES holds the same values for the sidebar.
// v3.68: the explicit 5.5 ids are offered next to the aliases: an alias resolves to Claude Code's default of that family
// (opus -> 4.8), and `--model` outranks an in-session `/model`, so only a full id pins the 5.5 models.
// v3.73: Fable 5.2 (alias `fable`, full id first among the full ids), and any other model id as a custom id (below).
// The versioned ids offered come from the account's live model list (claudeVersionIds); this is the fallback without one.
const CLAUDE_FULL_MODELS = ['claude-fable-5-2', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const CLAUDE_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku']; // strongest first
const VERSIONED_ID_RE = /^claude-(fable|opus|sonnet|haiku)-(\d{1,2}(?:-\d{1,2})?)(?:-\d{8})?$/;

/**
 * The versioned Claude ids of a cached model list (model-list.js entries): strongest family first, newest first within a
 * family, one per version, a `[1m]` suffix dropped. No list, or none with a versioned id: CLAUDE_FULL_MODELS.
 */
function claudeVersionIds(models) {
  const found = new Map(); // 'opus 5.6' → { id, family, version }
  for (const m of Array.isArray(models) ? models : []) {
    for (const raw of [m?.resolved, m?.value]) {
      const id = typeof raw === 'string' ? raw.replace(/\[1m\]$/i, '') : '';
      const hit = VERSIONED_ID_RE.exec(id);
      if (!hit) continue;
      const [major, minor = 0] = hit[2].split('-').map(Number);
      const key = `${hit[1]} ${major}.${minor}`;
      if (!found.has(key)) found.set(key, { id, family: CLAUDE_FAMILIES.indexOf(hit[1]), version: major * 100 + minor });
    }
  }
  if (!found.size) return [...CLAUDE_FULL_MODELS];
  return [...found.values()].sort((a, b) => a.family - b.family || b.version - a.version).map((x) => x.id);
}

/** The newest id of each family of an ordered id list: the order the default second model steps down. */
const newestPerFamily = (ids) => ids.filter((id, i) => ids.findIndex((x) => VERSIONED_ID_RE.exec(x)?.[1] === VERSIONED_ID_RE.exec(id)?.[1]) === i);
const BOSS_MODELS = ['sonnet', 'opus', 'haiku', 'fable', ...CLAUDE_FULL_MODELS];
// Custom model id (contract v3.73), Claude Code engine only: a model the lists do not know yet, typed by the person or
// received in a handoff. THE one validator, used by the loader and both setters. The value becomes a process argument
// (`--model <id>`) and CLAUDE_CODE_SUBAGENT_MODEL, so: a letter or digit first (never parseable as a flag), then only
// letters, digits and . _ : / [ ] - (`sonnet[1m]`), 100 characters at most. No whitespace, quote or shell metacharacter.
const CUSTOM_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;
// `fixcloud/<model>` is refused: FixCloud support was removed (0.22.22) and old state still carries such ids; they must stay dropped, not become a custom id
const customModelValue = (v) => (typeof v === 'string' && CUSTOM_MODEL_RE.test(v) && !/^fixcloud\//i.test(v) ? v : null);
const BOSS_MODELS_BY_ENGINE = {
  claude: BOSS_MODELS,
  agy: ['flash', 'pro'],
  commandcode: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'deepseek/deepseek-v4-flash'],
  opencode: ['opencode/big-pickle'], // v3.40: `-m provider/model`; OpenCode's free model, no login needed
};
const bossModelValue = (v, engine) => {
  const e = engineValue(engine) || 'claude';
  if ((BOSS_MODELS_BY_ENGINE[e] || []).includes(v)) return v;
  // v3.73: a custom id, Claude Code only; another engine's own model left behind by an engine switch stays Auto
  return e === 'claude' && !listedBossModel(v) ? customModelValue(v) : null;
};
const listedBossModel = (v) => Object.values(BOSS_MODELS_BY_ENGINE).some((l) => l.includes(v));
// normalizeState keeps a model valid for ANY engine (switching back finds it again); only the launch args check the active engine
const anyEngineBossModel = (v) => listedBossModel(v) || customModelValue(v) !== null;
const withBossModel = (v) => (anyEngineBossModel(v) ? { bossModel: v } : {});

/** value: one of the project's engine's models, a custom id (Claude Code engine) or null (Auto). Same state when nothing changes. */
function setProjectBossModel(state, id, value) {
  const p = findProject(state, id);
  const v = bossModelValue(value, p?.engine);
  // v3.73: on Claude Code a refused value changes nothing (only null is Auto); elsewhere a model that does not fit is Auto, as before
  if (v === null && value != null && !engineValue(p?.engine)) return state;
  if (!p || (p.bossModel ?? null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { bossModel: _, ...rest } = x;
    return v === null ? rest : { ...rest, bossModel: v };
  }) };
}

/** The model the project pins its boss session to (for its engine), or null (Auto). */
const bossModelOf = (project) => bossModelValue(project?.bossModel, project?.engine);

/** The boss model's launch arguments for the project's engine: claude and agy `--model <v>`, Command Code and OpenCode `-m <id>`; [] for Auto. */
const bossModelArgs = (project) => {
  // v3.111: while the project runs on another account with the second model, that model is passed instead
  const fb = engineValue(project?.engine) ? null : fallbackModelOf(project);
  if (fb) return ['--model', fb];
  const v = bossModelOf(project);
  if (!v) return [];
  const e = engineValue(project?.engine);
  return e === 'commandcode' || e === 'opencode' ? ['-m', v] : ['--model', v];
};

// --- per-project subagent model (contract v3.14)
// Project.agentModel: 'sonnet' | 'haiku' | 'opus' runs every subagent of the project's sessions on that model;
// absent = Auto: the boss picks per agent (the plugin's manager brief). Never written for Auto.
const AGENT_MODELS = ['sonnet', 'haiku', 'opus', 'fable', ...CLAUDE_FULL_MODELS]; // v3.68: full ids flow unchanged into CLAUDE_CODE_SUBAGENT_MODEL
// v3.73: a custom id counts on the Claude Code engine only (the other engines map the listed values to their own models)
const agentModelValue = (v, engine) => {
  if (AGENT_MODELS.includes(v)) return v;
  return (engineValue(engine) || 'claude') === 'claude' ? customModelValue(v) : null;
};
// normalizeState keeps a custom id whatever the engine, like the boss model (switching back finds it again)
const withAgentModel = (v) => (agentModelValue(v) ? { agentModel: v } : {});

/** value: a listed model, a custom id (Claude Code engine) or null (Auto). Same state when nothing changes. */
function setProjectAgentModel(state, id, value) {
  const p = findProject(state, id);
  const v = agentModelValue(value, p?.engine);
  if (v === null && value != null) return state; // v3.73: a refused value changes nothing; only null is Auto
  if (!p || (p.agentModel ?? null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { agentModel: _, ...rest } = x;
    return v === null ? rest : { ...rest, agentModel: v };
  }) };
}

/** The model the project pins its subagents to, or null (Auto). */
// v3.111: a pinned subagent model follows the second model while the project is away on it
const agentModelOf = (project) => {
  const v = agentModelValue(project?.agentModel, project?.engine);
  return v && fallbackModelOf(project) ? fallbackModelOf(project) : v;
};
// v3.127: agents of a project with no pin (Auto) run on Sonnet by default; an Agent call that names a model still wins
/** The default model of the project's subagents: its pin, else Sonnet. */
const effectiveAgentModel = (project) => agentModelOf(project) ?? AGENT_MODEL_DEFAULT;

// --- per-project context cap (contract v3.15, v3.127)
// Project.contextCap: 100000 | 150000 | 200000 | 300000 | 400000 | 1000000 (Full) tokens makes Claude Code auto-compact at that
// size (CLAUDE_CODE_AUTO_COMPACT_WINDOW, accounts.js sessionEnv). Absent = Auto, never written: Auto means no cap
// (Claude Code's own window, like a plain terminal); the 1M option pins the whole window explicitly.
const CONTEXT_CAPS = [100000, 150000, 200000, 300000, 400000, 1000000]; // 300000: economy mode (economy.js)
const contextCapValue = (v) => (CONTEXT_CAPS.includes(v) ? v : null);
const withContextCap = (v) => (contextCapValue(v) ? { contextCap: v } : {});

/** value: 200000 | 400000 | null (Auto). Same state when nothing changes. */
function setProjectContextCap(state, id, value) {
  const p = findProject(state, id);
  if (value === ECO.ECONOMY.contextCap) return state; // economy-only value, not a manual choice
  const v = contextCapValue(value);
  if (!p || (p.contextCap ?? null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { contextCap: _, ...rest } = x;
    return v === null ? rest : { ...rest, contextCap: v };
  }) };
}

/** The project's auto-compact window in tokens, or null (Auto). */
const contextCapOf = (project) => contextCapValue(project?.contextCap);
/** The cap a Claude Code session of the project runs with: its own, else 0 (Auto: no cap, the model's own window). */
const effectiveContextCap = (project) => contextCapOf(project) ?? 0;

// --- per-project savings (contract v3.20)
// Project.savings: 'off' | 'strict'; absent = 'normal', the default (accounts.js SAVINGS holds what each level sets).
// Never written for Normal.
const savingsValue = (v) => (SAVINGS_LEVELS.includes(v) ? v : SAVINGS_DEFAULT);
const withSavings = (v) => (savingsValue(v) !== SAVINGS_DEFAULT ? { savings: v } : {});

/** value: 'off' | 'normal' | 'strict' (null or anything else: Normal). Same state when nothing changes. */
function setProjectSavings(state, id, value) {
  const p = findProject(state, id);
  const v = savingsValue(value);
  if (!p || savingsValue(p.savings) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { savings: _, ...rest } = x;
    return { ...rest, ...withSavings(v) };
  }) };
}

/** The project's savings level: 'off' | 'normal' | 'strict'. */
const savingsOf = (project) => savingsValue(project?.savings);

// --- per-project engine (contract v3.22)
// Project.engine: 'agy' runs Google Antigravity CLI in the project's tabs instead of Claude Code (v3.22);
// 'commandcode' runs Command Code's `commandcode` (contract v3.25); absent = Claude Code. Never written for Claude
// Code. Neither engine gets anything of Claude Code's setup (account folder, plugin, status line, memory, MCP
// config) or of the office (directory, journal, savings); the app observes both one way.
// 'opencode' runs OpenCode's `opencode` (contract v3.40), observed the same way.
const ENGINES = ['claude', 'agy', 'commandcode', 'opencode'];
const engineValue = (v) => (v === 'agy' || v === 'commandcode' || v === 'opencode' ? v : null);
const withEngine = (v) => (engineValue(v) ? { engine: v } : {});


/**
 * value: 'agy' | 'commandcode' | 'opencode' | 'claude' | null (both: Claude Code). Same state when nothing changes.
 */
function setProjectEngine(state, id, value) {
  const p = findProject(state, id);
  const v = engineValue(value);
  if (!p || engineValue(p.engine) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { engine: _, ...rest } = x;
    return v === null ? rest : { ...rest, engine: v };
  }) };
}

/** The program the project's tabs run: 'claude' | 'agy' | 'commandcode' | 'opencode'. */
const engineOf = (project) => engineValue(project?.engine) || 'claude';

// --- opt-in project files (contract v3.38, src/project-files.js)
// Project.projectFiles: true lets Agent Office write its files into the project folder for Antigravity / Command Code
// (manager brief, worker agent, Stop gate, the project's own MCP servers). Absent = off (the default). Never written for off.
/** @type {(v: unknown) => { projectFiles?: true }} */
const withProjectFiles = (v) => (v === true ? { projectFiles: true } : {});

/** value: true | false. Same state when nothing changes. */
function setProjectFiles(state, id, value) {
  const p = findProject(state, id);
  const v = value === true;
  if (!p || (p.projectFiles === true) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { projectFiles: _, ...rest } = x;
    return v ? { ...rest, projectFiles: true } : rest;
  }) };
}

/** v3.83 a project where several desks work at once, each in its own copy (worktree). Absent = one at a time. */
function setParallel(state, id, value) {
  const p = findProject(state, id);
  const v = value === true;
  if (!p || (p.parallel === true) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { parallel: _, ...rest } = x;
    return v ? { ...rest, parallel: true } : rest;
  }) };
}
/** v3.83 a project's desks (staff tabs) → [{ n, staffId, sessionId? }]; deskOf: one member's desk there, or null. */
const desksOf = (project) => tabsOf(project).filter((t) => t.staffId);
const deskOf = (project, staffId) => desksOf(project).find((t) => t.staffId === staffId) || null;
/** v3.217 Tab 1 was closed while other tabs are open: it leaves the strip and is not started until it is used again. */
const mainTabHidden = (p) => p?.mainClosed === true && tabsOf(p).length > 0;
/** v3.217 Marks or clears a closed tab 1; it is only marked when the project has another tab to show. */
function setMainClosed(state, projectId, closed) {
  const p = findProject(state, projectId);
  const want = Boolean(closed) && tabsOf(p).length > 0;
  if (!p || Boolean(p.mainClosed) === want) return state;
  const apply = ({ mainClosed: _m, ...rest }) => (want ? { ...rest, mainClosed: true } : rest);
  return { ...state, projects: state.projects.map((x) => (x.id === projectId ? apply(x) : x)) };
}
/** The tab's conversation id (n = MAIN_TAB: the project's own), kept so it continues that conversation after a restart or an update. An empty id clears it. */
function setDeskSession(state, projectId, n, sessionId) {
  const p = findProject(state, projectId);
  if (!p) return state;
  const drop = (o) => { const { sessionId: _s, ...rest } = o; return rest; };
  const apply = (o) => (sessionId ? { ...o, sessionId } : drop(o));
  if (n === MAIN_TAB) {
    if ((p.sessionId || '') === (sessionId || '')) return state;
    return { ...state, projects: state.projects.map((x) => (x.id !== projectId ? x : apply(x))) };
  }
  const t = tabsOf(p).find((x) => x.n === n);
  if (!t || t.shell || (t.sessionId || '') === (sessionId || '')) return state;
  return { ...state, projects: state.projects.map((x) => (x.id !== projectId ? x : { ...x, tabs: tabsOf(x).map((y) => (y.n === n ? apply(y) : y)) })) };
}

/** Whether the project lets Agent Office add its files. */
const projectFilesOf = (project) => project?.projectFiles === true;

// --- auto-approve permission prompts (contract v3.71)
// Project.autoApprove: true lets the plugin answer Claude Code's permission dialogs with allow for this project
// (AGENT_OFFICE_AUTO_APPROVE, accounts.js sessionEnv). Absent = off (the default). Never written for off.
/** @type {(v: unknown) => { autoApprove?: true }} */
const withAutoApprove = (v) => (v === true ? { autoApprove: true } : {});

/** value: true | false. Same state when nothing changes. */
function setProjectAutoApprove(state, id, value) {
  const p = findProject(state, id);
  const v = value === true;
  if (!p || (p.autoApprove === true) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { autoApprove: _, ...rest } = x;
    return v ? { ...rest, autoApprove: true } : rest;
  }) };
}

/** v3.128 Project.shareMcp: true = this project's sessions get the office MCP share (src/mcp-lean.js). Absent = off. */
function setProjectShareMcp(state, id, value) {
  const p = findProject(state, id);
  const v = value === true;
  if (!p || (p.shareMcp === true) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { shareMcp: _, ...rest } = x;
    return v ? { ...rest, shareMcp: true } : rest;
  }) };
}

/** Project.mcpOnly: a list of MCP server names this project's sessions get (strict); null/absent = all, as before. */
function setProjectMcpOnly(state, id, value) {
  const p = findProject(state, id);
  const v = MG.normalizeOnly(value);
  if (!p || JSON.stringify(Array.isArray(p.mcpOnly) ? p.mcpOnly : null) === JSON.stringify(v)) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { mcpOnly: _, ...rest } = x;
    return v ? { ...rest, mcpOnly: v } : rest;
  }) };
}

/** Whether the project's permission prompts are answered for the person: Claude Code projects only. */
const autoApproveOf = (project) => project?.autoApprove === true && engineOf(project) === 'claude';

// --- skip permissions (contract v3.72)
// Project.skipPermissions: true starts the project's Claude Code tabs with --dangerously-skip-permissions (bypass
// mode: nothing asks, the session's agents inherit it). Absent = off (the default). Never written for off.
const SKIP_PERMISSIONS_FLAG = '--dangerously-skip-permissions';
/** @type {(v: unknown) => { skipPermissions?: true }} */
const withSkipPermissions = (v) => (v === true ? { skipPermissions: true } : {});

/** value: true | false. Same state when nothing changes. */
function setProjectSkipPermissions(state, id, value) {
  const p = findProject(state, id);
  const v = value === true;
  if (!p || (p.skipPermissions === true) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { skipPermissions: _, ...rest } = x;
    return v ? { ...rest, skipPermissions: true } : rest;
  }) };
}

/** value: true | false (an explicit choice; null clears it back to the default: on only with bypass). */
function setProjectAutoDevelop(state, id, value) {
  const p = findProject(state, id);
  const v = typeof value === 'boolean' ? value : null;
  if (!p || (typeof p.autoDevelop === 'boolean' ? p.autoDevelop : null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { autoDevelop: _, ...rest } = x;
    return v === null ? rest : { ...rest, autoDevelop: v };
  }) };
}

/** Whether the project's Claude Code tabs start in bypass mode: Claude Code projects only. */
const skipPermissionsOf = (project) => project?.skipPermissions === true && engineOf(project) === 'claude';

/** The switch's launch arguments for a tab of the project: the flag, or [] (off, another engine, the HQ session). */
const skipPermissionsArgs = (project) => (!project?.hq && skipPermissionsOf(project) ? [SKIP_PERMISSIONS_FLAG] : []);

// --- backup account at the usage limit (contract v3.17, src/fallback.js)
// Project.backupAccount: 'auto' (any other logged-in account not at its limit) or an account id; absent = none.
// Project.homeAccount: the account the project was on before an automatic move to a backup; it goes back there once
// that account's limit resets. Never written when there is no automatic move in progress.
const withBackup = (v, known) => (v === 'auto' || (typeof v === 'string' && known.has(v)) ? { backupAccount: v } : {});
const withHome = (v, known, accountId) => (typeof v === 'string' && known.has(v) && v !== accountId ? { homeAccount: v } : {});

// --- the limit policy (contract v3.111, src/fallback.js planLimitMove)
// MODEL_ORDER: the app's ordered Claude model list (strongest first); the default second model is the one just below
// the project's current model. Project.limitModel: 'none' (wait) or a model of MODEL_ORDER; absent = that default.
// Project.fallbackModel: the second model the project runs on while away from its home account (only with homeAccount);
// passed as `--model` (bossModelArgs) and, for a pinned subagent model, as the subagent model; cleared on the way home.
const MODEL_ORDER = newestPerFamily(CLAUDE_FULL_MODELS); // without a live list
// any versioned id is a valid setting: the choices follow the account's live list, which this file does not see
const limitModelValue = (v) => (v === 'none' || (typeof v === 'string' && VERSIONED_ID_RE.test(v)) ? v : null);
const withLimitModel = (v) => (limitModelValue(v) ? { limitModel: v } : {});
const withFallbackModel = (v, home) => (home && customModelValue(v) ? { fallbackModel: v } : {});
/** The project's second-model setting: 'none', a model id, or null (the default: the next model below). */
const limitModelOf = (project) => limitModelValue(project?.limitModel);
/** The model the project runs on instead of its own while away (v3.111), or null. */
const fallbackModelOf = (project) => (project?.homeAccount ? customModelValue(project?.fallbackModel) : null);
/** value: 'none' | a model of MODEL_ORDER | null (default). Same state when nothing changes. */
function setProjectLimitModel(state, id, value) {
  const p = findProject(state, id);
  const v = limitModelValue(value);
  if (!p || (p.limitModel ?? null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { limitModel: _, ...rest } = x;
    return v === null ? rest : { ...rest, limitModel: v };
  }) };
}

/** value: null (none) | 'auto' | an account id. Same state when nothing changes or the account is unknown. */
function setProjectBackup(state, id, value) {
  const p = findProject(state, id);
  const v = value === 'auto' || state.accounts.some((a) => a.id === value) ? value : null;
  if (!p || (p.backupAccount ?? null) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { backupAccount: _, ...rest } = x;
    return v === null ? rest : { ...rest, backupAccount: v };
  }) };
}

/** The project's backup setting: 'auto', an account id, or null (none). */
const backupOf = (project) => (typeof project?.backupAccount === 'string' && project.backupAccount ? project.backupAccount : null);

/**
 * An automatic move at the usage limit: the project goes to accountId and remembers where it came from (the first
 * account of a chain stays the home). Moving onto the home itself forgets it.
 */
/** @param {any} state @param {string} id @param {string} accountId @param {{ model?: string | null }} [opts] */
function fallbackTo(state, id, accountId, { model } = {}) {
  const p = findProject(state, id);
  if (!p || p.accountId === accountId || !state.accounts.some((a) => a.id === accountId)) return state;
  const home = p.homeAccount || p.accountId;
  // v3.111 model: a second model to run on (kept while away; undefined keeps the one in use, null drops it); home drops it
  const fb = model === undefined ? customModelValue(p.fallbackModel) : customModelValue(model);
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { homeAccount: _, fallbackModel: __, ...rest } = x;
    return home === accountId ? { ...rest, accountId } : { ...rest, accountId, homeAccount: home, ...(fb ? { fallbackModel: fb } : {}) };
  }) };
}

/** Back to the home account (its limit reset): the home is forgotten. Same state when there is none. */
function returnHome(state, id) {
  const p = findProject(state, id);
  if (!p?.homeAccount || !state.accounts.some((a) => a.id === p.homeAccount)) return state;
  return fallbackTo(state, id, p.homeAccount);
}

// --- per-project account delegates (contract v3.56, src/delegate.js)
// Project.delegates: account ids whose agents the project's claude boss may delegate a scoped job to (never its own
// account). Stored only known, deduped, capped; never written empty (delegate.js withDelegates/delegatesValue). The
// boss sees them key-less (AGENT_OFFICE_DELEGATES) and runs them through the ao-delegate CLI; main.js owns the keys.
/** value: string[] of account ids (unknown/own ids dropped). Same state when nothing changes. */
function setProjectDelegates(state, id, ids) {
  const p = findProject(state, id);
  if (!p) return state;
  const known = new Set(state.accounts.map((a) => a.id).filter((x) => x !== p.accountId));
  const next = delegatesValue(ids, known);
  const cur = Array.isArray(p.delegates) ? p.delegates : [];
  if (cur.length === next.length && cur.every((v, i) => v === next[i])) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { delegates: _, ...rest } = x;
    return next.length ? { ...rest, delegates: next } : rest;
  }) };
}

/** The account ids this project may delegate to (never written empty). */
const delegatesOf = (project) => (Array.isArray(project?.delegates) ? project.delegates : []);

// Claude Code's session history folder: <account folder or ~/.claude>/projects/<path, non-alphanumerics → '-'>
// (tried: /Users/a/.claude → -Users-a--claude). If it has a .jsonl, `claude --continue` finds a session to resume.
// (Command Code names its folders differently: token-usage.js ccSlugOf, contract v3.25.)
const historyDir = (projectDir, configDir, home) =>
  path.join(configDir || path.join(home, '.claude'), 'projects', String(projectDir).replace(/[^a-zA-Z0-9]/g, '-'));

/** The projects as the renderer gets them (v3.44: since connections are gone, all of a project's fields). */
const forRenderer = (projects) => projects.map((p) => ({ ...p }));

/**
 * What saveState writes to state.json: the file's unknown keys kept, the old `lastProject` dropped, the state on top.
 * App-added MCP servers (v3.44) keep only their known fields, so a token or header can never be written there.
 */
function stateFile(prev, state) {
  const { lastProject, ...rest } = prev && typeof prev === 'object' ? prev : {};
  const out = { ...rest, ...state };
  // v3.183 an emptied map is omitted from the state: say so explicitly, or the old one would come back from the file
  for (const k of ['remoteGroups', 'groupColors', 'pinned', 'sessionPins', 'vpnConsent', 'vpnConsentMac', 'vpnMfa', 'vpnMfaMac', 'authenticator', 'authenticatorMac']) if (state && !(k in state)) out[k] = undefined;
  for (const k of ['mcpServers']) if (Array.isArray(out[k])) {
    out[k] = out[k].map(({ id, name, type, url, scope, held }) => ({ id, name, type, url, scope, ...(held ? { held } : {}) }));
  }
  // v3.84 the person's roles: plain one-string texts, no runtime flags
  if (Array.isArray(out.customRoles)) out.customRoles = out.customRoles.map(customRoleFile);
  return out;
}


// --- economy override and token budget (contract v3.133)
/** value: 'inherit' | 'on' | 'off'. Same state when nothing changes. */
function setProjectEconomy(state, id, value) {
  const p = findProject(state, id);
  const v = ECO.economyValue(value);
  if (!p || ECO.economyValue(p.economy) === v) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { economy: _, ...rest } = x;
    return { ...rest, ...ECO.withEconomy(v) };
  }) };
}
/** value: a budget (budget.js normalizeBudget) or null to remove it. Same state when nothing changes. */
function setProjectBudget(state, id, value) {
  const p = findProject(state, id);
  const v = BG.normalizeBudget(value);
  if (!p || JSON.stringify(p.budget || null) === JSON.stringify(v)) return state;
  return { ...state, projects: state.projects.map((x) => {
    if (x.id !== id) return x;
    const { budget: _, ...rest } = x;
    return v ? { ...rest, budget: v } : rest;
  }) };
}

module.exports = {
  setTeamRoot, projectIdOfPty,
  setProjectEconomy, setProjectBudget,
  forRenderer, stateFile,
  historyDir,
  mainTabHidden, setMainClosed, MAIN_TAB, normalizeTabs, tabsOf, tabPtyId, parsePtyId, ptyIdsOf, allPtyIdsOf, tabDir, resolvePty, followsProjectAccount,
  nextTabNumber, worktreeRoot, worktreeBranch, worktreeDir, addTab, removeTab, sessionAliases, projectPlaces,
  setParallel, desksOf, deskOf, setDeskSession, setGroup, setRemoteGroup, dropMachineGroups, cleanRemoteGroups, setGroupColor: PG.setGroupColor, setPinned: PIN.setPinned, setSessionPin: PIN.setSessionPin, reorderProjects, renameGroup, renameProject, nameTaken, cleanName, NAME_MAX,
  newId, projectName, findProject, setHqDir, hqProject, isHqId,
  /** state.hq (v3.46) normalized next to the rest */
  normalizeState: (raw, o) => ({ ...normalizeState(raw, o), hq: HQ.normalizeHq(raw?.hq), routines: ROUT.normalizeRoutines(raw?.routines), routinesCfg: ROUT.normalizeCfg(raw?.routinesCfg) }), findByDir,
  addProject, removeProject, isRemovable, setActive, setProjectAccount, setProjectManager, managerOf, setProjectChrome, chromeOf, chromeArgs,
  BOSS_MODELS, BOSS_MODELS_BY_ENGINE, bossModelValue, setProjectBossModel, bossModelOf, bossModelArgs,
  AGENT_MODELS, setProjectAgentModel, agentModelOf, claudeVersionIds, newestPerFamily, MODEL_ORDER, limitModelOf, fallbackModelOf, setProjectLimitModel, CUSTOM_MODEL_RE, customModelValue,
  CONTEXT_CAPS, setProjectContextCap, contextCapOf, effectiveContextCap, AGENT_MODEL_DEFAULT, effectiveAgentModel,
  setProjectSavings, savingsOf,
  ENGINES, setProjectEngine, engineOf,
  setProjectFiles, projectFilesOf,
  setProjectAutoApprove, autoApproveOf, setProjectShareMcp, setProjectMcpOnly,
  SKIP_PERMISSIONS_FLAG, setProjectAutoDevelop, setProjectSkipPermissions, skipPermissionsOf, skipPermissionsArgs,
  setProjectBackup, backupOf, fallbackTo, returnHome,
  setProjectDelegates, delegatesOf,
};
