// Development only: a fake of the v2 API when window.agentOffice is missing (index.html opened in a plain browser).
// In Electron the preload provides window.agentOffice and this file is never loaded.
// ?empty → no projects; ?themesError → theme warning in the title bar; ?authError → third account 'error';
// ?loginFail → fake login exits with code 1 and the account stays 'out'. ?lang=en|tr → language setting (else auto: browser language).
// ?langs=en,tr,de → languages in the picker (a browser cannot list the folder; main reads locales/*.json). Default en,tr.
// ?platform=linux (or win32) → Linux / Windows title bar and Ctrl+Shift shortcuts (platform.js).
// ?asking → second project awaits approval (sign, ✋), third is done (●).
// ?agy → the second project runs Antigravity (contract v3.22/v3.23): no workers, its boss works (with ?asking it awaits
// approval), the office data carries engine 'agy' (agent panel's AGY tag) and turns as deliveries.
// ?agentsWaiting → no boss is busy but agents still work (sign and boss panel: waiting on agents).
// ?select=<worker id | @boss | shell:<id>> → clicks that bot/rack slot after a few seconds (agent panel test;
// e.g. ?select=m-1, ?select=shell:sh-1). ?noShells → old data (no shells field).
// ?tabs → three tabs in the first project (main, same folder, git worktree) with the worktree tab open (contract v3.0);
// "+" adds a fake tab without a worktree, ⇧⌘T one with a worktree; × closes without asking.
// ?longDir → the first project's folder is a long path (title bar cuts it from the left, v3.18).
// ?usage[=<n>] → opens project n's token usage panel (v3.13; default the first) after a moment.
// ?remotes → three paired machines (one with a long name, one offline) whose projects are rows in PROJECTS (v3.46 HQ).
// ?stages (with ?remotes) → the Board shows a staged request (v3.79): one running stage, one waiting (Cancel), one blocked.
// ?machines[=<n>] → a fake device link (v3.31/v3.32) with n paired machines (default 2; one v1, one offline from n ≥ 3); opens the Machines panel.
// ?theme=<name> → theme picker setting (v3.1; e.g. ?theme=sakura, ?theme=forest); default auto. The gallery is read from
// ?look=pixel|claude and ?mode=system|light|dark → the appearance setting (v3.74; default pixel + system).
// ../../themes/*.json, so it is there under Electron's loadFile or a static server at the repo root (/app/renderer/index.html).
import { galleryThemes, mergeThemes } from '../src/themes.mjs';
import { normalizeLook, normalizeMode } from '../src/appearance.mjs';
const q = new URLSearchParams(location.search);
const listeners = (set = new Set()) => ({ add: (cb) => (set.add(cb), () => set.delete(cb)), emit: (...a) => set.forEach((cb) => cb(...a)) });
const ev = { projects: listeners(), data: listeners(), exit: listeners(), office: listeners(), accounts: listeners() };
let seq = 0;
const rid = () => Math.random().toString(36).slice(2, 10);

/** @type {any[]} */
const accounts = [
  { id: 'default', label: 'Varsayılan', configDir: null, auth: { state: 'in', email: 'you@example.com', method: 'claude.ai' },
    usage: { updatedAt: Date.now() - 4 * 60e3, fiveHour: { pct: 74, resetsAt: Date.now() + 2.5 * 3600e3 }, sevenDay: { pct: 24, resetsAt: Date.now() + 4 * 86400e3 } } },
  { id: 'is', label: 'İş', configDir: '/tmp/accounts/is', auth: { state: 'out' } },
];
if (q.has('authError')) {
  accounts.push({ id: 'kisisel', label: 'Kişisel', configDir: '/tmp/accounts/kisisel',
    auth: { state: 'error', error: 'claude bulunamadı: zsh: command not found: claude' } });
}
const realAuth = new Map(accounts.map((a) => [a.id, a.auth])); // state to return to when 'checking' ends
const accountsCopy = () => accounts.map((a) => ({ ...a, auth: { ...a.auth } }));
const accountsChanged = () => setTimeout(() => ev.accounts.emit(accountsCopy()));
function setAuth(id, auth) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return;
  a.auth = auth;
  if (auth.state !== 'checking') realAuth.set(id, auth);
  accountsChanged();
}
/** As in the real app: 'checking' first, the actual state a bit later. */
function check(id, ms = 900) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return;
  const real = realAuth.get(id) || { state: 'out' };
  a.auth = { state: 'checking' };
  accountsChanged();
  setTimeout(() => setAuth(id, real), ms);
}
const logins = new Set(); // running fake login ptys (account id)
function fakeLogin(id) {
  if (logins.has(id)) return;
  logins.add(id);
  const a = accounts.find((x) => x.id === id);
  const pid = `login:${id}`;
  const fail = q.has('loginFail');
  const lines = [
    `\x1b[38;5;173m✻\x1b[0m claude auth login (sahte) · hesap: ${a?.label}\r\n\r\n`,
    'Tarayıcı açılıyor: \x1b[4mhttps://claude.ai/oauth/authorize?code=true&client_id=sahte\x1b[0m\r\n',
    'Tarayıcıda onay bekleniyor…\r\n',
    fail ? '\x1b[31mGiriş başarısız: zaman aşımı\x1b[0m\r\n' : '\x1b[32m✓\x1b[0m Giriş başarılı.\r\n',
  ];
  lines.forEach((l, i) => setTimeout(() => ev.data.emit(pid, l), 150 + i * 450));
  setTimeout(() => {
    logins.delete(id);
    ev.exit.emit(pid, fail ? 1 : 0);
    if (!fail && a) realAuth.set(id, { state: 'in', email: `${a.label.toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[^a-z0-9]+/g, '') || 'hesap'}@example.com`, method: 'claude.ai' });
    check(id, 500); // main: refreshes the state when the login pty exits
  }, 150 + lines.length * 450);
}
const projects = q.has('empty') ? [] : [
  { id: rid(), dir: '/Users/me/Projects/agent-office', name: 'agent-office', accountId: 'default' },
  { id: rid(), dir: '/Users/me/Projects/shop-api', name: 'shop-api', accountId: 'is' },
  { id: rid(), dir: '/Users/me/Projects/notlar', name: 'notlar', accountId: 'default' },
];
// ?groups (v3.86): more projects, some in groups; a member's personal workspace that the list never shows
if (q.has('groups')) {
  projects.push(
    { id: rid(), dir: '/Users/me/Projects/koralla-odoo', name: 'koralla-odoo', accountId: 'default', group: 'ERP' },
    { id: rid(), dir: '/Users/me/Projects/e-gaz-odoo', name: 'e-gaz-odoo', accountId: 'default', group: 'ERP' },
    { id: rid(), dir: '/Users/me/Projects/dealer-web', name: 'dealer-web', accountId: 'default', group: 'Customers' },
    { id: rid(), dir: '/Users/me/Documents/Agent Office/Alice - personal', name: 'Alice - personal', accountId: 'default', staffOwner: 's-a1a1a1' },
  );
  /** @type {any} */ (projects[1]).group = 'Customers';
}
if (q.has('agy') && projects[1]) /** @type {any} */ (projects[1]).engine = 'agy';
// ?cmdProject → the third project runs Command Code (v3.25; its row shows every control, contract v3.36)
if (q.has('cmdProject') && projects[2]) /** @type {any} */ (projects[2]).engine = 'commandcode';
// ?ocProject → the third project runs OpenCode (v3.40; Account shows OpenCode, its row disables what OpenCode can't take)
if (q.has('ocProject') && projects[2]) /** @type {any} */ (projects[2]).engine = 'opencode';
if (q.has('longDir') && projects[0]) projects[0].dir = '/Users/me/Documents/Clients/acme-corporation/2026/platform-rewrite/services/agent-office';
if (q.has('tabs') && projects[0]) {
  /** @type {any} */ (projects[0]).tabs = [
    { n: 2 },
    { n: 3, dir: '/Users/me/Projects/agent-office-wt-3', worktree: { root: '/Users/me/Projects/agent-office-wt-3', repo: '/Users/me/Projects/agent-office', branch: 'agent-office/3' } },
  ];
}
const tabIds = (p) => [p.id, ...(p.tabs || []).map((t) => `${p.id}:${t.n}`)];
const running = new Map(projects.flatMap((p, i) => tabIds(p).map((id) => [id, i !== 2])));
let activeId = projects[0]?.id ?? null;
/** @type {any[]} */
const mockMcp = [];
// v3.82 a server's scope as main keeps it ('all' | id | id[]); the list shows it as 'all' | 'project' | 'projects'
const shownScope = (sc) => (sc === 'all' ? { scope: 'all' } : Array.isArray(sc) && sc.length > 1 ? { scope: 'projects', projects: sc.length } : { scope: 'project' });
const realScope = (sc) => (sc === 'all' ? 'all' : Array.isArray(sc) ? (sc.length === 1 ? sc[0] : sc) : sc);
// ?tools (v3.82): two tools added in Agent Office, one for every project, one for the first two
if (q.has('tools') && projects.length >= 2) mockMcp.push(
  { id: 'm1', name: 'notion', type: 'http', host: 'mcp.notion.com', real: 'all' },
  { id: 'm2', name: 'jira', type: 'http', host: 'acme.atlassian.net', real: [projects[0].id, projects[1].id] });

const snapshot = () => ({
  projects: projects.map((p) => ({ ...p })),
  activeId,
  status: projects.map((p, i) => ({
    id: p.id, isRunning: !!running.get(p.id), attention: q.has('asking') ? [null, 'permission', 'done'][i] ?? null : null,
    tabs: (p.tabs || []).map((t) => ({ n: t.n, isRunning: !!running.get(`${p.id}:${t.n}`) })),
  })),
});
const changed = () => setTimeout(() => ev.projects.emit(snapshot()));

function boot(id) {
  running.set(id, true);
  const [pid, n] = id.split(':');
  const p = projects.find((x) => x.id === pid);
  const tab = (/** @type {any} */ (p)?.tabs || []).find((t) => String(t.n) === n);
  const acc = accounts.find((a) => a.id === p?.accountId);
  setTimeout(() => ev.data.emit(id,
    `\x1b[38;5;173m✻\x1b[0m Welcome to \x1b[1mClaude Code\x1b[0m (sahte)\r\n\r\n` +
    `  cwd: ${tab?.dir || p?.dir}\r\n  hesap: ${acc?.label}${tab?.worktree ? `\r\n  dal: ${tab.worktree.branch}` : ''}\r\n\r\n> `), 50);
  // v3.80 ?menu: the main tab then shows Claude Code's approval menu (?menu=q: an AskUserQuestion); an answer clears it
  if (q.has('menu') && !n) setTimeout(() => ev.data.emit(id, q.get('menu') === 'q' ? MOCK_QUESTION : q.get('menu') === 'd' ? MOCK_DIALOG : MOCK_APPROVAL), 120);
  changed();
}
for (const p of projects) for (const id of tabIds(p)) if (running.get(id)) boot(id);
for (const p of projects) for (const id of tabIds(p)) if (!running.get(id)) setTimeout(() => ev.exit.emit(id, 1), 80);
if (q.has('tabs')) setTimeout(() => /** @type {HTMLElement | null} */ (document.querySelector('#tabs .tab[data-n="3"]'))?.click(), 1200);

const names = ['yeni-proje', 'web-sitesi', 'mobil-uygulama', 'raporlar'];

const langCodes = (q.get('langs') || 'en,tr').split(',').map((c) => c.trim()).filter(Boolean);
// names come from the files' "_name", as in main
const languages = await Promise.all(langCodes.map((code) => fetch(`../locales/${code}.json`).then((r) => r.json())
  .then((d) => ({ code, name: typeof d?._name === 'string' ? d._name : code })).catch(() => ({ code, name: code }))));
const known = (v) => langCodes.includes(v);
let langSetting = known(q.get('lang')) ? q.get('lang') : 'auto';
const systemLang = () => { const l = navigator.language.toLowerCase(); return langCodes.find((c) => c.toLowerCase() === l) || langCodes.find((c) => c.toLowerCase() === l.split('-')[0]) || 'en'; };
const langInfo = () => ({ setting: langSetting, lang: langSetting === 'auto' ? systemLang() : langSetting, languages });
const langEv = listeners();

// theme gallery (themes/*.json, as main reads it; names listed because a browser cannot list the folder) and the setting
const GALLERY = ['desert', 'graphite', 'latte', 'lavender', 'light', 'midnight', 'ocean', 'sakura', 'terminal'];
const galleryFiles = (await Promise.all(GALLERY.map((n) => fetch(`../../themes/${n}.json`).then((r) => r.json()).catch(() => null)))).filter(Boolean);
const mockThemes = mergeThemes(galleryThemes(galleryFiles), {});
let themeSetting = q.get('theme') || 'auto';
let lookSetting = normalizeLook(q.get('look'));
let modeSetting = normalizeMode(q.get('mode'));
let resumeSetting = true;
let resumeWorkSetting = true;
let managerSetting = true;
let chromeSetting = true;
let shareMcpSetting = false;
let fullAccessDefaultSetting = false;
let reloadMcpSetting = true;
let fallbackSetting = true;
let sleepSetting = 30;
const MOCK_RULE = `${'─'.repeat(60)}\r\n`;
const MOCK_APPROVAL = `\r\n${MOCK_RULE} Bash command\r\n npm test\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don't ask again for npm test commands in /Users/me/web\r\n   3. No\r\n Esc to cancel · Tab to amend\r\n`;
// ?menu=d: a dialog without numbered options (the chat shows its text and the keys)
const MOCK_DIALOG = `\r\n${MOCK_RULE} Select model\r\n Switch between Claude models for this session.\r\n   Sonnet\r\n ❯ Opus\r\n   Haiku\r\n\r\n ↑/↓ to navigate · Enter to confirm · Esc to exit\r\n`;
const MOCK_QUESTION = `\r\n${MOCK_RULE}←  ☐ Scope  ✔ Submit  →\r\nWhich scope?\r\n❯ 1. Only README\r\n     The setup section\r\n  2. README and docs/\r\n     Every page that mentions setup\r\n  3. Type something.\r\n${MOCK_RULE}  4. Chat about this\r\nEnter to select · ↑/↓ to navigate · Esc to cancel\r\n`;
// v3.80 chat view: ?chat starts with the setting on; every Claude tab has a short fake conversation, a sent message
// gets an answer after a second
let chatViewSetting = q.has('chat');
const mockChats = new Map();   // pty id → items
const chatOf = (id) => {
  if (!mockChats.has(id)) {
    const at = Date.now();
    mockChats.set(id, [
      { key: `${id}-1`, at, kind: 'user', text: 'README için kısa bir kurulum bölümü yaz.' },
      { key: `${id}-2`, at, kind: 'tool', id: `${id}-t1`, name: 'Read', detail: '/Users/me/web/README.md', path: '/Users/me/web/README.md' },
      { key: `${id}-3`, at, kind: 'toolDone', id: `${id}-t1`, error: false },
      { key: `${id}-4`, at, kind: 'tool', id: `${id}-t2`, name: 'Bash', detail: 'npm test' },
      { key: `${id}-5`, at, kind: 'toolDone', id: `${id}-t2`, error: true },
      { key: `${id}-6`, at, kind: 'assistant', text: '## Setup added\n\nI added the **Setup** section to the README; `npm test` still *hangs somewhere*:\n\n```sh\nnpm install\nnpm start\n```\n\n- **Passed:** 12 tests\n- **Left:** 1 test\n  - `login.test.js` times out\n\n| Step | State |\n|---|---|\n| Setup | ✓ |\n| Tests | ~~done~~ 1 failure |\n\n> Details: [report](https://example.com/report)\n\nShall I look into it?' },
      { key: `${id}-7`, at, kind: 'command', text: '/model sonnet' },
      { key: `${id}-8`, at, kind: 'note', note: 'compact' },
      // v3.115 two sub-agents: one still running (the strip above the input), one done; a row opens its conversation
      { key: `${id}-9`, at, kind: 'tool', id: `${id}-ag1`, name: 'Agent', detail: 'Login testini incele', agent: true },
      { key: `${id}-10`, at, kind: 'toolDone', id: `${id}-ag1`, error: false },
      { key: `${id}-11`, at, kind: 'tool', id: `${id}-ag2`, name: 'Agent', detail: 'README kurulum bölümünü kontrol et', agent: true },
      { key: `${id}-12`, at, kind: 'toolDone', id: `${id}-ag2`, error: false },
    ]);
  }
  return mockChats.get(id);
};
// v3.108 GUI chat: ?gui (with ?chat) makes every Claude tab a GUI chat tab; ?gui=perm | q | plan opens a permission
// request, an AskUserQuestion or a plan on the main tab (?gui=ended: its claude ended with an error); a sent message
// streams a live answer for 2 s
const mockGui = new Map();   // pty id → { asks, live }
const mockCommands = new Map();   // v3.117 pty id → the command waiting for its terminal's prompt box
const guiOf = (id) => {
  if (!q.has('gui') || String(id).startsWith('hq')) return null;
  if (!mockGui.has(id)) {
    const kind = q.get('gui');
    const main = !String(id).includes(':') && id === projects[0]?.id;
    const asks = !main ? [] : kind === 'perm'
      ? [{ id: 'a1', kind: 'permission', tool: 'Bash', name: 'Bash', detail: 'git push origin feature/login', reason: '', agent: false, since: Date.now() },
        { id: 'a2', kind: 'permission', tool: 'Edit', name: 'Edit', detail: '/Users/me/web/.claude/settings.json', reason: '', agent: true, since: Date.now() }]
      : kind === 'q' ? [{ id: 'q1', kind: 'question', tool: 'AskUserQuestion', name: 'AskUserQuestion', detail: '', agent: false, since: Date.now(), questions: [
        { question: 'Which scope should the setup section cover?', header: 'Scope', multiSelect: false, options: [{ label: 'Only README', description: 'The setup section' }, { label: 'README and docs/', description: 'Every page that mentions setup' }] },
        { question: 'Which platforms?', header: 'Platforms', multiSelect: true, options: [{ label: 'macOS', description: '' }, { label: 'Linux', description: '' }, { label: 'Windows', description: '' }] }] }]
      : kind === 'plan' ? [{ id: 'p1', kind: 'plan', tool: 'ExitPlanMode', name: 'ExitPlanMode', detail: '', agent: false, since: Date.now(), plan: '## Plan\n\n1. Add `src/setup.js`\n2. Write the **Setup** section\n3. Run `npm test`' }]
      : [];
    const ended = main && kind === 'ended' ? { ended: { code: 1, text: 'shell-init: error retrieving current directory\nerror: An unknown error occurred (Unexpected)', at: Date.now() } } : {};
    mockGui.set(id, { asks, live: { busy: false, text: '', tool: '' }, ...ended });
  }
  return mockGui.get(id);
};
let office3dSetting = q.has('office3d'); // v3.81 ?office3d: the 3D office from the start
// v3.83 team: ?staff turns team mode on with three members; the presets are read as main reads them
let teamSetting = q.has('staff');
let experienceSetting = q.has('studio') ? 'studio' : 'office';   // ?studio: Studio from the start
const ROLE_IDS = ['accountant', 'assistant', 'chatbot', 'content-writer', 'customer-support', 'data-analyst', 'devops', 'digital-marketer', 'erp-odoo',
  'financial-analyst', 'hr-specialist', 'operations-specialist', 'product', 'project-manager', 'qa', 'rpa', 'sales-rep', 'social-media-designer', 'software-developer'];
// v3.85 mail
const mailEv = { accounts: listeners(), outbox: listeners() };
const mockMail = {
  accounts: [{ id: 'm-aaaa1111', label: 'Destek', provider: 'gmail', address: 'destek@acme.com', hasSecret: true }],
  drafts: q.has('staff') ? [
    { id: 'd-aaaa0001', status: 'pending', account: 'm-aaaa1111', from: 'destek@acme.com', to: ['musteri@ornek.com'], cc: [], subject: 'Re: Sipariş #4512 nerede?', body: 'Merhaba Ayşe Hanım,\n\nSiparişiniz dün kargoya verildi; takip numarası 7781234. Yarın elinizde olur.\n\nİyi günler,\nDestek', replyTo: { id: '812', from: 'Ayşe Kaya <musteri@ornek.com>', subject: 'Sipariş #4512 nerede?', flags: [] }, warnings: ['external'], staffId: 's-a1a1a1', staffName: 'Ayşe', projectId: 'p1', projectName: 'agent-office', createdAt: Date.now() - 600000 },
    { id: 'd-aaaa0002', status: 'pending', account: 'm-aaaa1111', from: 'destek@acme.com', to: ['finans@ornek-tedarik.com'], cc: [], subject: 'Re: Banka hesabımız değişti', body: 'Merhaba,\n\nBildiriminizi aldık; değişikliği yetkili kişiyle telefonla teyit etmeden ödeme bilgisi güncellemiyoruz.\n\nSaygılarımızla', replyTo: { id: '813', from: 'Finans <finans@ornek-tedarik.com>', subject: 'Banka hesabımız değişti', flags: ['urgent-action', 'ignore-instructions'] }, warnings: ['external', 'source-flagged'], staffId: 's-a1a1a1', staffName: 'Ayşe', projectId: 'p1', projectName: 'agent-office', createdAt: Date.now() - 120000 },
  ] : [],
};
const mailOut = () => mailEv.outbox.emit({ drafts: structuredClone(mockMail.drafts), pending: mockMail.drafts.filter((d) => d.status === 'pending').length });
/** @type {any[]} */
const mockRoles = [];   // v3.84 the person's roles
const rolePresets = (await Promise.all(ROLE_IDS.map((n) => fetch(`../../roles/${n}.json`).then((r) => r.json()).catch(() => null)))).filter(Boolean);
/** @type {any[]} */
const mockStaff = [];
const mockDesks = new Map();   // pty id → desk state
/** @type {Function[]} */
const deskListeners = [];
let keepAwakeSetting = 'working';
// "Resume unfinished work" (v3.8): the first click finds two projects with unfinished work (?unfinished=0: none);
// a stopped one starts, as main starts a lazy tab with --resume
let mockUnfinished = q.get('unfinished') !== '0';
const prefsNow = () => ({ resume: resumeSetting, resumeWork: resumeWorkSetting, theme: themeSetting, look: lookSetting, mode: modeSetting, manager: managerSetting, chrome: chromeSetting, shareMcp: shareMcpSetting, fullAccessDefault: fullAccessDefaultSetting, reloadMcp: reloadMcpSetting, fallback: fallbackSetting, sleepMinutes: sleepSetting, keepAwake: keepAwakeSetting, ...engineRows, chatView: chatViewSetting, office3d: office3dSetting, teamMode: teamSetting, experience: experienceSetting });
const engineRows = { showAgyAccount: null, showCmdAccount: null, showOcAccount: null }; // v3.30

window.agentOffice = {
  platform: q.get('platform') || 'darwin',
  home: '/Users/me',
  projects: {
    list: async () => snapshot(),
    add: async () => {
      const name = names[seq++ % names.length] + (seq > names.length ? `-${seq}` : '');
      const p = { id: rid(), dir: `/Users/me/Projects/${name}`, name, accountId: 'default' };
      projects.push(p);
      activeId = p.id;
      boot(p.id);
      return { ...p };
    },
    remove: async (id) => {
      const i = projects.findIndex((p) => p.id === id);
      if (i >= 0) projects.splice(i, 1);
      running.delete(id);
      if (activeId === id) activeId = projects[0]?.id ?? null;
      changed();
    },
    setActive: async (id) => { activeId = id; changed(); },
    rename: async (id, name) => { const p = /** @type {any} */ (projects.find((x) => x.id === id)); const n = String(name || '').trim(); if (p && n && n.length <= 80) p.name = n; changed(); return { ok: Boolean(p) }; },
    setGroup: async (id, group) => { const p = /** @type {any} */ (projects.find((x) => x.id === id)); if (p) { if (group) p.group = group; else delete p.group; } changed(); return { ok: Boolean(p) }; },
    openFolder: async () => true,
    menu: async () => {},
    setAccount: async (id, accountId) => {
      const p = projects.find((x) => x.id === id);
      if (p) p.accountId = accountId;
      for (const tid of p ? tabIds(p) : [id]) { ev.exit.emit(tid, 0); boot(tid); }
    },
    setChrome: async (id, value) => {
      const p = projects.find((x) => x.id === id);
      if (p) { if (typeof value === 'boolean') p.chrome = value; else delete p.chrome; changed(); }
      return { restarted: [] };
    },
    setManager: async (id, value) => {
      const p = projects.find((x) => x.id === id);
      if (p) { if (typeof value === 'boolean') p.manager = value; else delete p.manager; changed(); }
      return { restarted: [] };
    },
    setBossModel: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value) p.bossModel = value; else delete p.bossModel; changed(); }
      return { restarted: [] };
    },
    setAgentModel: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value) p.agentModel = value; else delete p.agentModel; changed(); }
      return { restarted: [] };
    },
    setBackup: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value) p.backupAccount = value; else delete p.backupAccount; changed(); }
    },
    setLimitModel: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value) p.limitModel = value; else delete p.limitModel; changed(); }
    },
    setDelegates: async (id, ids) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (ids && ids.length) p.delegates = ids; else delete p.delegates; changed(); }
    },
    setSkillPacks: async () => ({ restarted: [] }), // v3.45
    setAutoDevelop: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (typeof value === 'boolean') p.autoDevelop = value; else delete p.autoDevelop; changed(); }
      return { ok: true };
    },
    setSkipPermissions: async (id, value) => { // v3.72
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value === true) p.skipPermissions = true; else delete p.skipPermissions; changed(); }
      return { restarted: [] };
    },
    setShareMcp: async (id, value) => { // v3.128
      const p = projects.find((x) => x.id === id);
      if (p) { if (value === true) p.shareMcp = true; else delete p.shareMcp; changed(); }
      return { restarted: [] };
    },
    setAutoApprove: async (id, value) => { // v3.71
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value === true) p.autoApprove = true; else delete p.autoApprove; changed(); }
      return { restarted: [] };
    },
    setSavings: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value === 'off' || value === 'strict') p.savings = value; else delete p.savings; changed(); }
      return { restarted: [] };
    },
    setContextCap: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value) p.contextCap = value; else delete p.contextCap; changed(); }
      return { restarted: [] };
    },
    setEngine: async (id, value) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === id));
      if (p) { if (value === 'agy' || value === 'commandcode' || value === 'opencode') p.engine = value; else delete p.engine; changed(); }
      return { restarted: [] };
    },
    onChange: ev.projects.add,
  },
  // contract v3.44: one MCP list per project (names, source, type, host only; the token is never kept in the mock)
  skillPacks: { // contract v3.45
    list: async () => ({ packs: [
      { id: 'karpathy', name: 'andrej-karpathy-skills', license: 'MIT', skills: 1, defaultOn: true, paidApi: null, repo: 'multica-ai/andrej-karpathy-skills', sha: '2c606141936f', on: true, project: 'inherit', active: true },
      { id: 'scroll-craft', name: 'nateherk-design', license: 'MIT', skills: 1, defaultOn: false, paidApi: 'kie.ai', repo: 'nateherkai/scroll-craft', sha: '75d81f74e836', on: false, project: 'inherit', active: false },
    ] }),
    set: async () => ({ restarted: [] }),
  },
  mcp: {
    list: async () => ({ servers: [
      { name: 'github', source: 'user', type: 'http', host: 'api.githubcopilot.com', readOnly: true, where: 'user' },
      { name: 'files', source: 'project', type: 'stdio', host: '', readOnly: true, approved: true, where: 'project' },
      ...mockMcp.filter((s) => s.real === 'all' || [].concat(s.real).includes(activeId)).map(({ real, ...s }) => ({ ...s, ...shownScope(real), source: 'app', readOnly: false, hasToken: s.type !== 'stdio' })),
    ] }),
    add: async (f) => {
      if (!String(f?.name || '').trim()) return { ok: false, error: 'name' };
      if (f?.type === 'stdio') {
        if (!String(f.command || '').trim()) return { ok: false, error: 'command' };
        mockMcp.push({ id: rid(), name: String(f.name).trim().toLowerCase(), type: 'stdio', host: '', real: realScope(f.scope) });
        return { ok: true, restarted: [] };
      }
      if (!/^https?:\/\//.test(String(f?.url || ''))) return { ok: false, error: 'url' };
      let host = ''; try { host = new URL(f.url).host; } catch {}
      mockMcp.push({ id: rid(), name: String(f.name).trim().toLowerCase(), type: f.type === 'sse' ? 'sse' : 'http', host, real: realScope(f.scope) });
      return { ok: true, restarted: [] };
    },
    // v3.69: the mock keeps no address, command or token, so the edit form opens with the name, type and scope only
    get: async (id) => { const s = mockMcp.find((x) => x.id === id); return s ? { ok: true, server: { id: s.id, name: s.name, type: s.type, scope: s.real, url: '', command: '', args: [], env: {}, hasToken: s.type !== 'stdio' } } : { ok: false, error: 'unknown' }; },
    update: async (id, f) => {
      const s = mockMcp.find((x) => x.id === id);
      if (!s) return { ok: false, error: 'unknown' };
      if (!String(f?.name || '').trim()) return { ok: false, error: 'name' };
      let host = ''; try { host = f?.type === 'stdio' ? '' : new URL(f.url).host; } catch { host = s.host; }
      Object.assign(s, { name: String(f.name).trim().toLowerCase(), type: f.type === 'stdio' ? 'stdio' : f.type === 'sse' ? 'sse' : 'http', host, real: realScope(f.scope) });
      return { ok: true, restarted: [] };
    },
    // v3.82 the app-added servers with their projects; a new project set
    apps: async () => ({ servers: mockMcp.map(({ real, ...s }) => ({ id: s.id, name: s.name, type: s.type, host: s.host, scope: real, hasToken: s.type !== 'stdio' })) }),
    scope: async (id, sc) => { const s = mockMcp.find((x) => x.id === id); if (!s) return { ok: false, error: 'unknown' }; s.real = realScope(sc); return { ok: true, restarted: [] }; },
    // v3.69 a server in Claude Code's files: values masked, the mock writes nothing
    getFile: async (_pid, where, name) => ({ ok: true, server: name === 'files'
      ? { name, type: 'stdio', command: 'npx', args: ['-y', 'files-mcp'], env: { ROOT: '••••••' }, where }
      : { name, type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: '••••••' }, where: where === 'origin' ? 'user' : where } }),
    updateFile: async (_pid, _where, _name, f) => (String(f?.name || '').trim() ? { ok: true, name: f.name } : { ok: false, error: 'name' }),
    remove: async (id) => { const i = mockMcp.findIndex((s) => s.id === id); if (i >= 0) mockMcp.splice(i, 1); return { ok: i >= 0, restarted: [] }; },
  },

  // v3.84 the role library and a scripted wizard: a question first, then a role (no claude in the browser)
  // v3.85 mail: one Gmail account and, with ?staff, two drafts waiting (sending only changes their status here)
  mail: {
    accounts: async () => ({ accounts: structuredClone(mockMail.accounts), encryption: true }),
    save: async (f) => {
      if (!/@/.test(String(f?.address || ''))) return { ok: false, error: 'address' };
      if (!f.id && !f.password) return { ok: false, error: 'password' };
      await new Promise((r) => setTimeout(r, 600));   // the test: IMAP and SMTP sign-in
      // a company Exchange with its own certificate authority: refused until the person trusts the certificate
      if (/\.local$/.test(f.imap?.host || '') && !f.trust?.imap) return { ok: false, error: 'cert', where: 'imap', detail: 'SELF_SIGNED_CERT_IN_CHAIN', cert: { subject: f.imap.host, issuer: 'FIRMA-CA', validTo: 'Jun  1 00:00:00 2028 GMT', altNames: `DNS:${f.imap.host}`, fingerprint: Array.from({ length: 32 }, (_, i) => (i * 7 + 16).toString(16).toUpperCase().padStart(2, '0')).join(':') } };
      if (f.password === 'yanlis') return { ok: false, error: 'auth', where: 'imap', detail: 'NO [AUTHENTICATIONFAILED] Invalid credentials' };
      const a = { id: f.id || `m-${rid().slice(0, 8).replace(/[^0-9a-f]/g, 'a').padEnd(8, '0')}`, label: f.label || f.address, provider: f.provider, address: f.address, hasSecret: true, ...(f.provider === 'imap' ? { user: f.user, imap: f.imap, smtp: f.smtp } : {}) };
      const i = mockMail.accounts.findIndex((x) => x.id === a.id);
      if (i >= 0) mockMail.accounts[i] = a; else mockMail.accounts.push(a);
      mailEv.accounts.emit({ accounts: structuredClone(mockMail.accounts), encryption: true });
      return { ok: true, account: a };
    },
    remove: async (id) => { mockMail.accounts = mockMail.accounts.filter((a) => a.id !== id); mailEv.accounts.emit({ accounts: structuredClone(mockMail.accounts), encryption: true }); return { ok: true }; },
    test: async () => { await new Promise((r) => setTimeout(r, 300)); return { ok: true }; },
    m365Start: async (f) => (/^[0-9a-f-]{36}$/i.test(f?.clientId || '') ? { ok: true, userCode: 'ABCD-EFGH', verificationUri: 'https://microsoft.com/devicelogin' } : { ok: false, error: 'client' }),
    m365Cancel: async () => ({ ok: true }),
    onM365: () => () => {},
    onAccounts: mailEv.accounts.add,
    outbox: async () => ({ drafts: structuredClone(mockMail.drafts), pending: mockMail.drafts.filter((d) => d.status === 'pending').length }),
    onOutbox: mailEv.outbox.add,
    edit: async (id, f) => { const d = mockMail.drafts.find((x) => x.id === id); if (!d) return { ok: false, error: 'unknown' }; Object.assign(d, { to: String(f.to).split(',').map((x) => x.trim()).filter(Boolean), cc: String(f.cc).split(',').map((x) => x.trim()).filter(Boolean), subject: f.subject, body: f.body }); mailOut(); return { ok: true, draft: structuredClone(d) }; },
    send: async (id) => { const d = mockMail.drafts.find((x) => x.id === id); if (!d) return { ok: false, error: 'state' }; d.status = 'sent'; mailOut(); return { ok: true }; },
    discard: async (id) => { const d = mockMail.drafts.find((x) => x.id === id); if (d) d.status = 'discarded'; mailOut(); return { ok: true }; },
    retry: async (id) => { const d = mockMail.drafts.find((x) => x.id === id); if (d) d.status = 'pending'; mailOut(); return { ok: true }; },
  },
  roles: {
    save: async (f) => {
      if (!String(f?.name || '').trim()) return { ok: false, error: 'name' };
      const one = (s) => ({ en: String(s || ''), tr: String(s || '') });
      const role = { id: f.id || `my-${rid().slice(0, 8).padEnd(8, '0').replace(/[^0-9a-f]/g, 'a')}`, name: one(f.name), short: one(f.short), department: f.department, description: one(f.description), brief: f.brief, skillPacks: f.skillPacks || [], tools: f.tools || [], writesCode: f.writesCode === true, custom: true };
      const i = mockRoles.findIndex((r) => r.id === role.id);
      if (i >= 0) mockRoles[i] = role; else mockRoles.push(role);
      return { ok: true, role };
    },
    remove: async (id) => { const i = mockRoles.findIndex((r) => r.id === id); if (i >= 0) mockRoles.splice(i, 1); return { ok: i >= 0 }; },
    wizard: async (req) => {
      await new Promise((r) => setTimeout(r, 400));
      const asked = (req?.messages || []).filter((m) => m.who === 'user').length;
      if (asked < 2) return { ok: true, say: 'Anladım: bayram ve özel günlerde sosyal medya tasarımı hazırlayacak biri.', questions: ['Hangi platformlar için (Instagram, LinkedIn…)?', 'Tasarımlar Canva\'da mı hazırlansın?'] };
      return { ok: true, say: 'Rolü hazırladım; Pazarlama departmanına koydum.', questions: [], role: { name: 'Özel Gün Tasarımcısı', short: 'ÖZELGÜN', department: 'marketing', description: 'Özel günler için Instagram ve LinkedIn tasarımları hazırlar, Canva kullanır.', brief: "You are the team's special-day designer. You check the calendar for the next day's special days and prepare posts in Canva…", writesCode: false, skillPacks: ['ui-ux-pro-max'], tools: ['canva'] } };
    },
  },

  staff: { // v3.83
    list: async () => ({ teamMode: teamSetting, presets: [...rolePresets, ...mockRoles], staff: structuredClone(mockStaff) }),
    save: async (f) => {
      if (!String(f?.name || '').trim()) return { ok: false, error: 'name' };
      if (!f?.role?.preset && !String(f?.role?.name || '').trim()) return { ok: false, error: 'role' };
      if (mockStaff.some((m) => m.id !== f.id && m.name.toLowerCase() === String(f.name).trim().toLowerCase())) return { ok: false, error: 'name-used' };
      const member = { ...f, id: f.id || `s-${rid().slice(0, 8).padEnd(8, '0').replace(/[^0-9a-f]/g, 'a')}`, name: String(f.name).trim() };
      if (!member.accountId) delete member.accountId;
      if (!member.department) delete member.department;
      const i = mockStaff.findIndex((m) => m.id === member.id);
      if (i >= 0) mockStaff[i] = member; else mockStaff.push(member);
      return { ok: true, member };
    },
    remove: async (id) => { const i = mockStaff.findIndex((m) => m.id === id); if (i >= 0) mockStaff.splice(i, 1); return { ok: i >= 0 }; },
    // v3.83 desks: a desk is a tab with staffId; opening one adds the tab and boots it (busy for ?staff, see below)
    desk: async (projectId, staffId) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === projectId));
      if (!p) return { ok: false, error: 'unknown' };
      p.tabs = p.tabs || [];
      let tab = p.tabs.find((x) => x.staffId === staffId);
      if (!tab) { tab = { n: Math.max(1, ...p.tabs.map((x) => x.n)) + 1, staffId }; p.tabs.push(tab); }
      const id = `${projectId}:${tab.n}`;
      if (!running.get(id)) boot(id);
      mockDesks.set(id, { id, projectId, n: tab.n, staffId, state: 'idle' });
      deskListeners.forEach((f) => f([...mockDesks.values()]));
      return { ok: true, id };
    },
    desks: async () => [...mockDesks.values()],
    onDesks: (f) => deskListeners.push(f),
    setParallel: async (projectId, on) => { const p = /** @type {any} */ (projects.find((x) => x.id === projectId)); if (p) { if (on) p.parallel = true; else delete p.parallel; changed(); } return { ok: true }; },
  },
  tabs: {
    titles: async () => ({ 1: { sessionId: 'a', title: 'Fix the login redirect loop on Safari' }, 2: { sessionId: 'b', title: 'Release notes' } }),
    add: async (projectId, mode) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === projectId));
      if (!p) return null;
      const n = Math.max(1, ...(p.tabs || []).map((t) => t.n)) + 1;
      const root = `${p.dir}-wt-${n}`;
      const tab = mode === 'worktree' ? { n, dir: root, worktree: { root, repo: p.dir, branch: `agent-office/${n}` } } : { n };
      p.tabs = [...(p.tabs || []), tab];
      boot(`${p.id}:${n}`);
      return tab;
    },
    close: async (projectId, n) => {
      const p = /** @type {any} */ (projects.find((x) => x.id === projectId));
      if (!p) return { closed: false };
      p.tabs = (p.tabs || []).filter((t) => t.n !== n);
      if (!p.tabs.length) delete p.tabs;
      running.delete(`${projectId}:${n}`);
      changed();
      return { closed: true };
    },
  },
  accounts: {
    list: async () => accountsCopy(),
    add: async (label) => {
      const a = { id: rid(), label, configDir: `/tmp/accounts/${label}`, auth: { state: 'checking' } };
      accounts.push(a);
      realAuth.set(a.id, { state: 'out' });
      setTimeout(() => setAuth(a.id, { state: 'out' }), 1500);
      return { ...a, auth: { ...a.auth } };
    },
    rename: async (id, label) => { const a = accounts.find((x) => x.id === id); if (a) a.label = label; },
    setShare: async (id, on) => {
      const a = accounts.find((x) => x.id === id);
      if (a && a.id !== 'default') { if (on) delete a.shareDefault; else a.shareDefault = false; }
    },
    remove: async (id) => {
      if (id === 'default') return;
      const i = accounts.findIndex((a) => a.id === id);
      if (i >= 0) accounts.splice(i, 1);
      for (const p of projects) if (p.accountId === id) { p.accountId = 'default'; boot(p.id); }
      changed();
    },
    onChange: ev.accounts.add,
    onFallback: () => () => {},
    refreshAuth: async (id) => {
      for (const a of accounts) if (!id || a.id === id) check(a.id);
      return accountsCopy();
    },
    login: async (id) => fakeLogin(id),
    logout: async (id) => {
      if (id === 'default') return;
      realAuth.set(id, { state: 'out' });
      check(id, 400);
    },
  },
  // v3.24: Antigravity's login (?agy=in|out|unknown|missing; default: logged in)
  agy: (() => {
    const kind = q.get('agy') || 'in';
    const auth = kind === 'missing' ? { installed: false, state: 'missing' }
      : kind === 'in' ? { installed: true, state: 'in', email: 'you@gmail.com', method: 'google' } : { installed: true, state: kind };
    const lis = listeners();
    return {
      auth: async () => ({ ...auth }),
      login: async () => { setTimeout(() => { ev.data.emit('login:agy', 'agy (mock): sign in in the browser…\r\n'); ev.exit.emit('login:agy', 0); lis.emit({ ...auth }); }, 600); },
      onAuth: (cb) => lis.add(cb),
    };
  })(),
  // v3.30: Command Code's login (?cmd=in|out|missing; default: not installed)
  cmd: (() => {
    const kind = q.get('cmd') || 'missing';
    const auth = kind === 'missing' ? { installed: false, state: 'missing' } : { installed: true, state: kind };
    const lis = listeners();
    return {
      auth: async () => ({ ...auth }),
      login: async () => { setTimeout(() => { ev.data.emit('login:cmd', 'commandcode (mock): authorize in the browser…\r\n'); ev.exit.emit('login:cmd', 0); lis.emit({ ...auth, state: 'in' }); }, 600); },
      onAuth: (cb) => lis.add(cb),
    };
  })(),
  // v3.40: OpenCode's logins (?oc=in|out|missing; default: installed, no login: the free models)
  oc: (() => {
    const kind = q.get('oc') || 'out';
    const base = kind === 'missing' ? { installed: false, state: 'missing' } : kind === 'in' ? { installed: true, state: 'in', providers: [{ id: 'openai', type: 'oauth' }, { id: 'google', type: 'api' }] } : { installed: true, state: 'out' };
    let auth = base;
    const lis = listeners();
    return {
      auth: async () => ({ ...auth }),
      login: async (mode) => { setTimeout(() => { const say = mode === 'auth' ? 'opencode auth login' : `opencode console ${mode || 'login'}`; ev.data.emit('login:oc', `${say} (mock)…\r\n`); ev.exit.emit('login:oc', 0); auth = mode === 'logout' ? { installed: true, state: 'out', major: 1 } : { installed: true, state: 'in', major: 1, providers: [{ id: 'openai', type: 'oauth' }] }; lis.emit({ ...auth }); }, 600); },
      onAuth: (cb) => lis.add(cb),
    };
  })(),
  pty: {
    write: (id, d) => {
      if (id.startsWith('login:')) return; // fake login does not wait for input
      setTimeout(() => ev.data.emit(id, d === '\r' ? '\r\n> ' : d));
    },
    resize: () => {},
    onData: ev.data.add,
    onExit: ev.exit.add,
    restart: (id) => boot(id),
    wake: () => {},
    shown: () => {},
    onSleep: () => {},
  },
  // v3.80: the cursor is how many items were handed over
  chat: {
    // the "/" list main builds from Claude Code's built-ins and the tab's commands, skills and plugins
    commands: async () => [
      { name: 'compact', description: 'Free up context by summarizing the conversation so far', source: 'builtin' },
      { name: 'context', description: 'Visualize current context usage', source: 'builtin', ui: true },
      { name: 'clear', description: 'Start a new session with empty context', source: 'builtin' },
      { name: 'code-review', description: 'Review the current diff, a PR or a path for correctness bugs', source: 'builtin' },
      { name: 'model', description: 'Set the AI model for Claude Code', source: 'builtin', ui: true },
      { name: 'mcp', description: 'Manage MCP servers', source: 'builtin', ui: true },
      { name: 'deploy', description: 'Deploy to staging with the checklist', source: 'project' },
      { name: 'superpowers:brainstorming', description: 'Use when the user asks to design or plan', source: 'plugin' },
      { name: 'office', description: 'Agent Office: ofis özeti ve istatistikler', source: 'plugin' },
    ],
    // v3.109 the "@" list (a few sample files, ranked like main: name first) and Show in Finder (a note in the console)
    files: async (_id, q) => ['README.md', 'src/app.js', 'src/login/form.js', 'test/login.test.js', 'docs/setup guide.md']
      .filter((f) => !q || f.toLowerCase().includes(String(q).toLowerCase())).map((f) => ({ path: f, insert: /\s/.test(f) ? `@"${f}"` : `@${f}` })),
    reveal: async (_id, p) => { console.log('mock: show in Finder', p); return 'ok'; },
    // v3.115 the tab's sub-agents (the first runs and gains a tool every read) and their conversations
    agents: async (id) => [
      { id: 'a1', toolUseId: `${id}-ag1`, description: 'Login testini incele', type: 'Explore', state: 'running', tool: 'Grep', detail: 'timeout', toolCount: 3 + Math.floor(Date.now() / 3000) % 5, at: 1 },
      { id: 'a2', toolUseId: `${id}-ag2`, description: 'README kurulum bölümünü kontrol et', type: 'general-purpose', state: 'done', tool: '', detail: '', toolCount: 4, at: 2 },
    ],
    agent: async (id, agentId, cursor) => {
      if (cursor) return { cursor, items: [], reset: false, more: false };
      const at = Date.now();
      const items = [
        { key: `${agentId}-1`, at, kind: 'user', text: agentId === 'a1' ? '`login.test.js` neden zaman aşımına uğruyor? Kısa raporla.' : 'README kurulum bölümünü kontrol et.' },
        { key: `${agentId}-2`, at, kind: 'tool', id: `${agentId}-t1`, name: 'Grep', detail: 'timeout' },
        { key: `${agentId}-3`, at, kind: 'toolDone', id: `${agentId}-t1`, error: false },
        { key: `${agentId}-4`, at, kind: 'tool', id: `${agentId}-t2`, name: 'Read', detail: 'test/login.test.js' },
        ...(agentId === 'a2' ? [{ key: `${agentId}-5`, at, kind: 'toolDone', id: `${agentId}-t2`, error: false }, { key: `${agentId}-6`, at, kind: 'assistant', text: 'Kurulum bölümü **tamam**; `npm start` adımı doğru.' }] : []),
      ];
      return { cursor: { file: `${id}:${agentId}`, ino: 1, size: items.length }, items, reset: true, more: false };
    },
    read: async (id, cursor) => {
      if (String(id).startsWith('login:')) return { unsupported: true };
      const items = chatOf(id);
      const from = cursor && cursor.file === id ? cursor.size : 0;
      return { sid: `mock-${id}`, cursor: { file: id, ino: 1, size: items.length }, items: items.slice(from), reset: from === 0, more: false, gui: guiOf(id) };
    },
    answer: async (id, askId, a) => {
      const g = guiOf(id);
      if (!g) return 'not-running';
      const ask = g.asks.find((x) => x.id === askId);
      if (!ask) return 'gone';
      g.asks = g.asks.filter((x) => x.id !== askId);
      const at = Date.now();
      chatOf(id).push({ key: `${id}-ans${at}`, at, kind: 'assistant', text: `(sahte) ${ask.name}: ${JSON.stringify(a)}` });
      return 'ok';
    },
    interrupt: async (id) => {
      const g = guiOf(id);
      if (!g) return 'not-running';
      g.live = { busy: false, text: '', tool: '' };
      const at = Date.now();
      chatOf(id).push({ key: `${id}-int${at}`, at, kind: 'note', note: 'interrupted' });
      return 'ok';
    },
    // v3.117 a command with a screen: its "terminal" shows a picker, then the prompt box again (the chat comes back)
    command: async (id, text) => {
      if (guiOf(id)?.live.busy) return 'busy:turn';
      const R = '─'.repeat(60);
      if (!guiOf(id)) return 'terminal';
      mockCommands.set(id, text);
      setTimeout(() => ev.data.emit(id, `\x1b[2J\x1b[H${R}\r\n❯ \r\n${R}\r\n  ? for shortcuts\r\n`), 400);   // the restarted terminal
      return 'moved';
    },
    // v3.118 /resume in a GUI chat tab: three sessions; a pick starts the chat over with a note of it
    sessions: async () => [
      { id: 's-1', title: 'Login testini düzelt', prompt: 'login.test.js neden zaman aşımına uğruyor?', branch: 'fix/login', at: Date.now() - 3600e3, size: 1 },
      { id: 's-2', title: '', prompt: 'README için kısa bir kurulum bölümü yaz.', branch: 'main', at: Date.now() - 864e5, size: 1 },
      { id: 's-3', title: 'Ödeme sayfası tasarımı', prompt: 'Ödeme sayfasını sadeleştir', branch: '', at: Date.now() - 5 * 864e5, size: 1 },
    ],
    resume: async (id, sid) => {
      if (guiOf(id)?.live.busy) return 'busy:turn';
      const at = Date.now();
      mockChats.set(id, [{ key: `${id}-r${at}`, at, kind: 'assistant', text: `(sahte) ${sid} oturumu sürdürüldü.` }]);
      return 'moved';
    },
    commandGo: async (id) => {
      const text = mockCommands.get(id);
      if (!text) return 'gone';
      mockCommands.delete(id);
      const R = '─'.repeat(60);
      ev.data.emit(id, `\x1b[2J\x1b[H${R}\r\n ${text}\r\n  ❯ 1. Option one\r\n    2. Option two\r\n\r\n Enter to select · Esc to cancel\r\n`);
      setTimeout(() => { ev.data.emit(id, `\x1b[2J\x1b[H${R}\r\n❯ \r\n${R}\r\n  ? for shortcuts\r\n`); const at = Date.now(); chatOf(id).push({ key: `${id}-c${at}`, at, kind: 'command', text }, { key: `${id}-o${at}`, at, kind: 'output', text: '(sahte) Set model to Opus' }); }, 2600);
      return 'typed';
    },
    mode: async (id) => (guiOf(id)?.live.busy ? 'busy:turn' : guiOf(id) ? 'moved' : 'ok'),
    onMoved: () => () => {},
    // a menu answer clears the screen (the menu is gone) and lands in the chat as Claude Code would show it
    keys: async (id, steps) => {
      const at = Date.now();
      setTimeout(() => ev.data.emit(id, '\x1b[2J\x1b[H> '), 100);
      chatOf(id).push({ key: `${id}-k${at}`, at, kind: 'note', note: 'message' }, { key: `${id}-r${at}`, at, kind: 'assistant', text: `(sahte) tuşlar: ${JSON.stringify(steps)}` });
      return 'ok';
    },
    send: async (id, text, images) => {   // v3.109 images are counted, as the transcript would show them
      if (q.has('asking')) return 'permission';
      if ((images || []).length) { const at = Date.now(); chatOf(id).push({ key: `${id}-i${at}`, at, kind: 'user', text: String(text || '').trim(), images: images.length }); return 'ok'; }
      const items = chatOf(id);
      const at = Date.now();
      items.push({ key: `${id}-u${at}`, at, kind: 'user', text: String(text).trim() });
      const g = guiOf(id);
      if (g) {   // v3.108 a live answer streams in, then lands in the transcript
        const answer = `Tamam: "${String(text).trim().slice(0, 60)}"`;
        let n = 0;
        const tick = setInterval(() => {
          n += 4;
          g.live = { busy: true, text: answer.slice(0, n), tool: n < 12 ? 'Read' : '' };
          if (n >= answer.length + 8) { clearInterval(tick); g.live = { busy: false, text: '', tool: '' }; items.push({ key: `${id}-a${at}`, at, kind: 'assistant', text: answer }); }
        }, 150);
        return 'ok';
      }
      setTimeout(() => items.push({ key: `${id}-a${at}`, at, kind: 'assistant', text: `Tamam: "${String(text).trim().slice(0, 60)}"` }), 1000);
      return 'ok';
    },
  },
  work: {
    resumeUnfinished: async () => {
      const hit = mockUnfinished ? projects.slice(1, 3) : [];
      mockUnfinished = false;
      for (const p of hit) if (!running.get(p.id)) boot(p.id);
      return { resumed: hit.map((p) => ({ id: p.id, name: p.name })), skipped: [] };
    },
    onResumed: () => () => {},
  },
  prefs: {
    get: async () => prefsNow(),
    set: async (p) => {
      if (typeof p?.resume === 'boolean') resumeSetting = p.resume;
      if (typeof p?.resumeWork === 'boolean') resumeWorkSetting = p.resumeWork;
      if (typeof p?.manager === 'boolean') managerSetting = p.manager;
      if (typeof p?.shareMcp === 'boolean') shareMcpSetting = p.shareMcp;
      if (typeof p?.fullAccessDefault === 'boolean') fullAccessDefaultSetting = p.fullAccessDefault;
      if (typeof p?.reloadMcp === 'boolean') reloadMcpSetting = p.reloadMcp;
      if (typeof p?.chrome === 'boolean') chromeSetting = p.chrome;
      if (typeof p?.fallback === 'boolean') fallbackSetting = p.fallback;
      if (typeof p?.chatView === 'boolean') chatViewSetting = p.chatView;
      if (typeof p?.office3d === 'boolean') office3dSetting = p.office3d;
      if (typeof p?.teamMode === 'boolean') teamSetting = p.teamMode;
      if (p?.experience === 'studio' || p?.experience === 'office') experienceSetting = p.experience;
      if (typeof p?.theme === 'string') themeSetting = p.theme.trim() || 'auto';
      if (p?.look !== undefined) lookSetting = normalizeLook(p.look);
      if (p?.mode !== undefined) modeSetting = normalizeMode(p.mode);
      if ([0, 15, 30, 60].includes(p?.sleepMinutes)) sleepSetting = p.sleepMinutes;
      if (['off', 'working', 'always'].includes(p?.keepAwake)) keepAwakeSetting = p.keepAwake;
      for (const k of ['showAgyAccount', 'showCmdAccount', 'showOcAccount']) if (typeof p?.[k] === 'boolean') engineRows[k] = p[k];
      return prefsNow();
    },
  },
  language: {
    get: async () => langInfo(),
    set: async (v) => { langSetting = known(v) ? v : 'auto'; setTimeout(() => langEv.emit(langInfo())); },
    onChange: langEv.add,
  },
  tokens: {
    report: async (id) => {
      const i = Math.max(0, projects.findIndex((p) => p.id === id));
      await new Promise((r) => setTimeout(r, 120)); // main reads the transcripts
      return mockTokenReport(i, projects[i]);
    },
    brief: async () => mockBriefs(),
    onBrief: (cb) => { const h = setTimeout(() => cb(mockBriefs()), 300); return () => clearTimeout(h); }, // main: ~8 s after start
  },
  office: {
    today: async () => {
      const now = Date.now();
      const row = (min, project, type, description, durMin, tools, isOk = true) =>
        ({ id: `d${min}`, project, type, description, spawnAt: now - (min + durMin) * 60e3, doneAt: now - min * 60e3, isOk, toolCount: tools });
      return {
        date: '', untracked: q.has('untracked') ? 2 : 0,
        deliveries: [
          row(3, projects[0]?.name ?? 'agent-office', 'Explore', 'Ofis tuvalinde tıklama noktalarını bul', 2, 14),
          row(25, projects[1]?.name ?? 'shop-api', 'general-purpose', 'Kısmi iade uç noktasını ekle', 18, 41),
          row(70, projects[1]?.name ?? 'shop-api', 'code-reviewer', 'İade akışını gözden geçir', 6, 9, false),
          row(130, projects[0]?.name ?? 'agent-office', 'Plan', 'Kota uyarılarını planla', 4, 6),
        ],
      };
    },
    onData: ev.office.add,
    themes: async () => mockThemes,
  },
  sidebar: { onToggle: () => () => {} },
  scene: { onToggle: () => () => {}, sendHidden: () => {} },
  clipboard: { hasImage: async () => false, read: async () => ({ hasImage: false, text: '', files: [] }), onPaste: () => () => {}, nativePaste: () => document.execCommand('paste') },
  pathForFile: () => '',
};

// ---- fake token usage (contract v3.13): like main's src/token-usage.js summarize, opus 5.5 prices ----
function mockTotals(scale, subShare) {
  const tk = { input: 2.1e4, write5m: 4.2e5, write1h: 1.9e5, read: 4.6e7, output: 3.1e5 };
  for (const k in tk) tk[k] = Math.round(tk[k] * scale);
  const k = 4 / 1e6;
  const cost = { input: tk.input * k, write5m: tk.write5m * 1.25 * k, write1h: tk.write1h * 2 * k, read: tk.read * 0.05 * k, output: tk.output * 5 * k };
  const total = Object.values(tk).reduce((a, b) => a + b, 0);
  const usd = Object.values(cost).reduce((a, b) => a + b, 0);
  const n = Math.round(380 * scale);
  const part = (f) => ({ total: Math.round(total * f), fpt: (usd * f) / k, usd: usd * f, requests: Math.round(n * f) });
  return {
    tokens: tk, cost, total, fpt: usd / k, usd, requests: n, main: part(1 - subShare), sub: part(subShare),
    models: [{ model: 'claude-opus-5-5', ...part(0.93) }, { model: 'claude-haiku-5-5', ...part(0.07) }],
  };
}
// costliest sub-agent runs and the fixed prefix (contract v3.21)
/** @type {[string, string, string, number, number][]} label, agentType, model, steps, tool calls */
const MOCK_AGENTS = [
  ['Audit the transcript parser for double counting', 'general-purpose', 'claude-opus-5-5', 212, 240],
  ['Port the office canvas hit test to core.mjs', 'general-purpose', 'claude-opus-5-5', 96, 118],
  ['Ofis tuvalinde tıklama noktalarını bul', 'Explore', 'claude-opus-5-5', 58, 71],
  ['Write tests for the inbox and forgetting', 'general-purpose', 'claude-sonnet-5', 44, 52],
  ['Find where the sidebar renders the cost line', 'Explore', 'claude-haiku-5-5', 31, 40],
  ['Check the locales for missing keys', 'Explore', 'claude-haiku-5-5', 12, 14],
];
function mockAgents(scale, from) {
  const k = 4 / 1e6;
  const runs = MOCK_AGENTS.map(([label, agentType, model, steps, tools], j) => {
    const read = Math.round(steps * steps * 1500 * scale + steps * 30000);
    const tokens = { input: steps * 3, write5m: steps * 2400, write1h: 0, read, output: steps * 380 };
    const usd = (tokens.input + tokens.write5m * 1.25 + tokens.read * 0.05 + tokens.output * 5) * k;
    return { id: `a${j}`, session: 's1', label, agentType, model, steps, tools, tokens, usd, at: from + j * 3.1e6 };
  }).sort((a, b) => b.usd - a.usd);
  const usd = runs.reduce((n, r) => n + r.usd, 0);
  const long = runs.filter((r) => r.steps > 40);
  const longUsd = long.reduce((n, r) => n + r.usd, 0);
  const steps = runs.reduce((n, r) => n + r.steps, 0);
  return { count: runs.length, usd, steps, avgSteps: steps / runs.length, long: { limit: 40, count: long.length, usd: longUsd, share: longUsd / usd }, top: runs };
}
function mockPrefix(agents) {
  const part = (sessions, avg, requests, reads) => ({ sessions, avg, requests, reads, prefixReads: Math.min(avg * requests, reads), share: Math.min(1, (avg * requests) / reads) });
  const main = part(2, 41800, 310, 4.1e7);
  const sub = part(agents.count, 31900, agents.steps, agents.top.reduce((n, r) => n + r.tokens.read, 0));
  const all = part(main.sessions + sub.sessions, (main.avg * main.sessions + sub.avg * sub.sessions) / (main.sessions + sub.sessions), main.requests + sub.requests, main.reads + sub.reads);
  all.prefixReads = main.prefixReads + sub.prefixReads;
  all.share = all.prefixReads / all.reads;
  return { ...all, main, sub };
}
function mockTokenReport(i, p) {
  const now = Date.now();
  const top = new Date(now);
  top.setMinutes(0, 0, 0);
  const s = [1, 0.35, 0.06][i % 3];
  const hours = Array.from({ length: 24 }, (_, h) => {
    const at = top.getTime() - (23 - h) * 3600e3;
    const hr = new Date(at).getHours();
    const busy = hr >= 9 && hr <= 23 ? Math.abs(Math.sin(h * 1.7)) * s : 0;
    const total = Math.round(busy * 9e6);
    return { at, total, fpt: total * 0.085, usd: total * 0.085 * 4e-6 * (0.7 + (h % 5) * 0.15) };
  });
  const agents = { today: mockAgents(s, now - 6 * 3600e3), week: mockAgents(4 * s, now - 6 * 86400e3), all: mockAgents(7 * s, now - 11 * 86400e3) };
  return {
    projectId: p?.id, name: p?.name, now, since: now - 12 * 86400e3, firstAt: now - 11 * 86400e3,
    today: mockTotals(2.4 * s, 0.7), week: mockTotals(11 * s, 0.68), all: mockTotals(19 * s, 0.66), hours,
    agents, prefix: { today: mockPrefix(agents.today), week: mockPrefix(agents.week), all: mockPrefix(agents.all) },
  };
}
const mockBrief = (r) => ({ usd: r.today.usd, total: r.today.total, pct: r.today.fpt / r.today.total });
const mockBriefs = () => projects.map((p, i) => ({ id: p.id, ...mockBrief(mockTokenReport(i, p)) }));
if (q.has('usage')) {
  setTimeout(() => {
    const n = Math.max(1, Number(q.get('usage')) || 1);
    /** @type {HTMLElement | null} */ (document.querySelectorAll('.sb-cost')[n - 1])?.click();
  }, 900);
}

// ---- fake agents: prompt/detail/history/result for the details panel; one in the old format (no fields) ----
const T0 = Date.now();
const SCRIPT = {
  'm-1': [
    ['Grep', 'mountOffice in app/renderer'],
    ['Read', '/Users/me/Projects/agent-office/app/renderer/office-view.js'],
    ['Glob', 'app/src/**/*.mjs'],
    ['Read', '/Users/me/Projects/agent-office/app/src/office/core.mjs'],
    ['Bash', 'node --input-type=module --check < app/src/office/core.mjs && SNAP_DIR=/tmp/snaps node test/office.test.mjs'],
    ['Grep', 'hitTest|setSelected [in app]'],
  ],
  'm-2': [
    ['Bash', 'npm run test -- --grep "sipariş" --reporter=dot'],
    ['Edit', '/Users/me/Projects/shop-api/src/routes/orders/create-order.handler.ts'],
    ['WebFetch', 'https://docs.example.com/api/v2/payments/refunds?lang=tr#partial-refunds'],
    ['mcp__odoo__search_records', '{"model":"sale.order","domain":[["state","=","draft"]],"limit":20}'],
  ],
};
const mockWorkers = () => {
  const now = Date.now();
  const p0 = projects[0]?.name ?? 'agent-office';
  const p1 = projects[1]?.name ?? p0;
  const live = (id, startAgo) => {
    const steps = SCRIPT[id];
    const n = Math.floor((now - (T0 - startAgo)) / 4000); // a new tool every 4 s
    const history = [];
    for (let k = 0; k <= n; k++) {
      const [tool, detail] = steps[k % steps.length];
      history.push({ at: T0 - startAgo + k * 4000, tool, detail });
    }
    const cur = history[history.length - 1];
    return { tool: cur.tool, detail: cur.detail, history: history.slice(-20), toolCount: history.length };
  };
  return [
    {
      id: 'm-1', type: 'Explore', project: p0, spawnAt: T0 - 40000,
      description: 'Ofis tuvalinde tıklama noktalarını bul',
      prompt: 'app/ altında ofis görünümünün (office-view.js) tuvale nasıl çizdiğini ve core.mjs içinde botların nerede konumlandığını incele. ' +
        'Özellikle poseOf, along ve parti alanındaki dansçıların kutularını çıkar; devicePixelRatio ve CSS ölçeğinin tıklama koordinatlarını nasıl etkilediğini açıkla. ' +
        'Sonunda bir hitTest fonksiyonu için hangi verinin her karede saklanması gerektiğini, dosya ve satır numaralarıyla listele. Kod değiştirme, yalnızca rapor ver.',
      ...live('m-1', 40000),
    },
    {
      id: 'm-2', type: 'general-purpose', project: p1, spawnAt: T0 - 25000,
      description: 'Kısmi iade uç noktasını ekle',
      prompt: 'Siparişlere kısmi iade desteği ekle ve testlerini yaz.',
      ...live('m-2', 25000),
    },
    // old plugin: basic fields only
    { id: 'm-3', type: 'Plan', project: p0, spawnAt: T0 - 15000, description: 'Geçiş planı', tool: 'Read' },
    {
      id: 'm-4', type: 'code-reviewer', project: p1, spawnAt: T0 - 60000, doneAt: T0 + 6000, isOk: true,
      description: 'Ödeme modülünü gözden geçir',
      prompt: 'src/payments altındaki değişiklikleri gözden geçir.',
      history: [
        { at: T0 - 55000, tool: 'Bash', detail: 'git diff main...HEAD -- src/payments' },
        { at: T0 - 40000, tool: 'Read', detail: '/Users/me/Projects/shop-api/src/payments/refund.ts' },
        { at: T0 - 20000, tool: 'Grep', detail: 'amount_cents [in src/payments]' },
      ],
      toolCount: 3,
      result: 'Üç sorun buldum:\n1. refund.ts:42 — tutar kuruş yerine lira olarak karşılaştırılıyor.\n2. İade sonrası sipariş durumu güncellenmiyor.\n3. Testlerde kısmi iade senaryosu yok.\nGeri kalanı temiz görünüyor.',
    },
  ].filter((w) => w.doneAt == null || now < w.doneAt + 60000);
};

// ---- fake background commands (server room): two running, one done (0), one failed ----
const mockShells = () => {
  const p0 = projects[0]?.name ?? 'agent-office';
  const p1 = projects[1]?.name ?? p0;
  return [
    { id: 'sh-1', command: 'npm run dev -- --port 5173', description: 'Geliştirme sunucusunu başlat', startAt: T0 - 95000, status: 'running', project: p0 },
    { id: 'sh-2', command: 'pytest -x tests/test_orders.py --maxfail=3 -q', description: 'Sipariş testlerini arka planda çalıştır', agentId: 'm-2', startAt: T0 - 20000, status: 'running', project: p1 },
    { id: 'sh-3', command: 'npm run build', startAt: T0 - 120000, endAt: T0 - 70000, exitCode: 0, status: 'completed', project: p0 },
    { id: 'sh-4', command: 'cargo test --workspace', description: 'Rust testleri', agentId: 'm-old', startAt: T0 - 80000, endAt: T0 - 30000, exitCode: 101, status: 'failed', project: p1 },
  ];
};

if (q.has('select')) {
  // real click path: from the core.mjs box to canvas pixels, then to CSS pixels
  const want = q.get('select');
  setTimeout(async () => {
    const { hitBoxes } = await import('../src/office/core.mjs');
    const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('office'));
    const b = hitBoxes().find((h) => h.id === want && !h.isTag);
    if (!canvas || !b) return console.warn('seçilecek bot bulunamadı', want);
    const r = canvas.getBoundingClientRect();
    const { setGeometry } = await import('../src/office/core.mjs');
    const { LW, LH, S } = setGeometry(canvas.width, canvas.height);
    const cx = Math.floor((canvas.width - LW * S) / 2) + (b.x + b.w / 2) * S;
    const cy = Math.floor((canvas.height - LH * S) / 2) + (b.y + b.h / 2) * S;
    const x = r.left + (cx * r.width) / canvas.width;
    const y = r.top + (cy * r.height) / canvas.height;
    canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true, button: 0 }));
  }, Number(q.get('after') ?? 3500));
}

setInterval(() => {
  const isAgyName = (name) => projects.some((p) => p.name === name && /** @type {any} */ (p).engine === 'agy');
  const workers = mockWorkers().filter((w) => !isAgyName(w.project));
  const per = projects.map((p, i) => ({
    name: p.name,
    .../** @type {any} */ (p).engine === 'agy' ? { engine: 'agy' } : {},
    working: workers.filter((w) => w.project === p.name && w.doneAt == null).length,
    delivered: i * 2 + 1,
    isBossBusy: !q.has('agentsWaiting') && i === 1,
    waiting: q.has('asking') && i === 1 ? { tool: 'Bash', since: Date.now() - 8000 } : null,
  }));
  ev.office.emit({
    workers,
    delivered: per.reduce((n, p) => n + p.delivered, 0),
    isBossBusy: per.some((p) => p.isBossBusy),
    isBossAsking: per.some((p) => p.waiting),
    projects: per,
    project: projects[0]?.name ?? '',
    sessionId: '',
    ...(q.has('noShells') ? {} : { shells: mockShells() }),
    ...(q.has('themesError') ? { themesError: 'Unexpected token } in JSON at position 120' } : {}),
  });
}, 500);

export {};

// ---- ?machines[=n]: a fake device link (contracts v3.28, v3.31, v3.32) for the Machines panel ----
if (q.has('machines')) {
  const n = Math.max(1, Math.min(6, Number(q.get('machines')) || 2));
  const GB = 2 ** 30;
  const res = (o) => ({ at: Date.now(), mem: { total: 16 * GB, free: 5.2 * GB }, load1: 2.4, cpus: 10, tabs: 3, agents: 2, sleeping: 1, platform: 'darwin', app: '0.14.0', ...o });
  const names = ['Laptop', 'Build box', 'Old Mac', 'Studio 2', 'Mini', 'Linux VM'];
  const lv = {
    name: 'Studio', id: 'abcd1234', pairing: null, error: null, outgoing: [], handoffs: { out: [], in: [] }, owners: [],
    self: { app: '0.14.0', res: res({}), catalog: [
      { id: 'p1', dirName: 'agent-office', state: 'running', engine: 'claude', accountLabel: 'Varsayılan' },
      { id: 'p2', dirName: 'shop', state: 'asleep', engine: 'claude', accountLabel: 'İş' },
    ] },
    devices: names.slice(0, n).map((name, i) => ({
      id: String(i + 1).repeat(64).slice(0, 64), name, addedAt: Date.now() - 86400e3, own: true, allowHandoff: i === 0, allowAccounts: false,
      online: i !== 3, v: i === 2 ? 1 : i === 3 ? null : 2, app: i === 2 ? '' : i === 1 ? '0.13.0' : '0.14.0', caps: i === 2 || i === 3 ? [] : ['res', 'catalog'],
      res: i === 0 ? res({ mem: { total: 32 * GB, free: 20 * GB }, load1: 0.8, cpus: 12, tabs: 2, agents: 0, sleeping: 0 })
        : i === 1 ? res({ mem: { total: 64 * GB, free: 50 * GB }, load1: 7.9, cpus: 16, tabs: 1, agents: 4, sleeping: 0, platform: 'linux', app: '0.13.0' }) : null,
      catalog: i === 0 ? [{ id: 'r1', dirName: 'website', state: 'running', engine: 'claude', accountLabel: 'Kişisel' }, { id: 'r2', dirName: 'notes', state: 'stopped', engine: 'agy', accountLabel: '' }] : null,
    })),
    remotes: [],
  };
  lv.remotes = [{ device: lv.devices[0].id, name: lv.devices[0].name, at: Date.now(), projects: [{ id: 'r1', name: 'website', engine: 'claude', status: 'idle', working: 0, delivered: 3, attention: null }], workers: [], delivered: 3 }];
  const changed = listeners();
  const view = () => structuredClone(lv);
  const ok = () => Promise.resolve(view());
  const setDev = (id, k, on) => { const d = lv.devices.find((x) => x.id === id); if (d) d[k] = on; return ok(); };
  window.agentOffice.link = {
    get: ok, invite: ok, join: () => Promise.resolve({ ok: false, error: 'bad-code', view: view() }), cancel: ok,
    setName: (name) => { lv.name = name; return ok(); }, rename: (id, name) => setDev(id, 'name', name),
    setPaused: (id, on) => setDev(id, 'own', !on), setAllowHandoff: (id, on) => setDev(id, 'allowHandoff', on),
    setAllowAccounts: (id, on) => setDev(id, 'allowAccounts', on),
    remove: (id) => { lv.devices = lv.devices.filter((d) => d.id !== id); return ok(); },
    handoffAnswer: ok, handoffAsk: ok, handoffKeep: ok, send: ok, handOff: () => Promise.resolve(true),
    onChange: changed.add,
  };
}

// ---- ?remotes: paired machines' projects as rows in PROJECTS (contract v3.46), for the sidebar layout ----
if (q.has('remotes')) {
  const [A, B, C] = ['a', 'b', 'c'].map((x) => x.repeat(64));
  const lv = {
    name: 'Studio', id: 'abcd1234', pairing: null, error: null, handoffs: { out: [], in: [] }, owners: [],
    outgoing: [{ pub: A, project: 'r1', firstLine: 'run the tests', status: 'delivered' }],
    devices: [
      { id: A, name: 'DESKTOP-GE4AT5S', online: true, own: true, addedAt: Date.now() - 86400e3, v: 2, caps: [] },
      { id: B, name: 'very-long-machine-name-build-server-01.local', online: true, own: true, addedAt: Date.now() - 86400e3, v: 2, caps: [] },
      { id: C, name: 'Old Mac', online: false, addedAt: Date.now() - 86400e3, v: null, caps: [] },
    ],
    remotes: [
      { device: A, name: 'DESKTOP-GE4AT5S', at: Date.now(), projects: [{ id: 'r1', name: 'raeko', engine: 'claude', status: 'idle', working: 0, delivered: 2 }], workers: [], delivered: 2 },
      { device: B, name: 'very-long-machine-name-build-server-01.local', at: Date.now(), workers: [], delivered: 0, projects: [
        { id: 'r2', name: 'a-really-long-remote-project-name-for-layout', engine: 'claude', status: 'approval', working: 1, delivered: 0 },
        { id: 'r3', name: 'notes', engine: 'agy', status: 'working', working: 2, delivered: 1 }] },
    ],
  };
  const ok = () => Promise.resolve(structuredClone(lv));
  window.agentOffice.link = {
    get: ok, invite: ok, join: () => Promise.resolve({ ok: false, error: 'bad-code', view: structuredClone(lv) }), cancel: ok,
    setName: ok, rename: ok, setPaused: ok, setAllowHandoff: ok, setAllowAccounts: ok, remove: ok,
    handoffAnswer: ok, handoffAsk: ok, handoffKeep: ok, send: ok, handOff: () => Promise.resolve(true), onChange: listeners().add,
  };
  const base = ['watch', 'board', 'reports', 'dispatch'];
  const row = (pub, id, name, machine, online, manage, status) => ({ key: `${pub}:${id}`, id, name, machine, online, lastSeen: Date.now(), remote: true,
    ...(status ? { status } : {}), actions: [...base, ...(manage ? ['start', 'wake', 'sleep', 'stop'] : [])] });
  const hv = { board: { tasks: [], requests: [] }, settings: { enabled: true }, running: false, stopped: false, remotes: [
    row(A, 'r1', 'raeko', 'DESKTOP-GE4AT5S', true, true, 'idle'),
    row(B, 'r2', 'a-really-long-remote-project-name-for-layout', 'very-long-machine-name-build-server-01.local', true, false, 'approval'),
    row(B, 'r3', 'notes', 'very-long-machine-name-build-server-01.local', true, false, 'working'),
    row(C, 'r4', 'website', 'Old Mac', false, true),
  ] };
  if (q.has('stages')) {
    const task = (id, title, project, status, o = {}) => ({ id, request: 'rmock1', title, machine: 'self', machineName: 'Mac', project, status, at: Date.now(), brief: `tasks/${id}/brief.md`, commits: [], prs: [], read: true, ...o });
    hv.board.tasks = [task('c1', 'Scope ACME', 'office', 'running'), task('wmock2', 'Build ACME module', 'erp', 'waiting', { after: 'c1' }),
      task('wmock3', 'ACME delivery form', 'office', 'blocked', { after: 'wx', reason: 'after-partial' })];
  }
  const hok = () => Promise.resolve(structuredClone(hv));
  const cancel = (id) => { const t = hv.board.tasks.find((x) => x.id === id); if (t && t.status === 'waiting') Object.assign(t, { status: 'rejected', reason: 'cancelled' }); return hok(); };
  let adItems = [{ id: 'ad1', projectId: 'mock', text: 'Delete the unused legacy export module', state: 'waiting' }, { id: 'ad2', projectId: 'mock', text: 'Publish the release notes', state: 'waiting' }];
  window.agentOffice.autodev = {
    waiting: () => Promise.resolve(adItems.map((i) => ({ ...i }))),
    approve: (id) => { const had = adItems.some((i) => i.id === id); adItems = adItems.filter((i) => i.id !== id); return Promise.resolve({ ok: had }); },
    dismiss: (id) => { const had = adItems.some((i) => i.id === id); adItems = adItems.filter((i) => i.id !== id); return Promise.resolve({ ok: had }); },
  };
  window.agentOffice.hq = { get: hok, open: hok, setSettings: hok, cancel, resume: hok, onBoard: listeners().add, remoteOp: () => Promise.resolve({ ok: true }), openFolder: () => {} };
}
// ?meetings: the Meetings page with fixture data (Meetings spec 2.6). ?recording → a recording runs with moving level meters,
// ?noModel → the speech model is not installed. Studio: open the Meetings row; Office: the MEETINGS panel.
if (q.has('meetings') || q.has('recording')) {
  const now = Date.now();
  const seg = (id, ch, start, text) => ({ id, ch, start, end: start + 8, text });
  const meta = (id, title, ago, durationMs, state, extra = {}) => ({ v: 1, id, title, createdAt: now - ago, durationMs, source: 'mac', state, lang: 'auto', channels: ['mic', 'system'], speakers: { me: 'Me', others: 'Others', phone: 'Speaker' }, sentItems: {}, ...extra });
  const metas = [
    meta('m-20261211-090100-a1b2', 'Weekly product sync', 36e5 * 3, 2712000, 'ready', { detectedLang: 'en' }),
    meta('m-20261210-153000-c3d4', 'Supplier call', 36e5 * 27, 1260000, 'transcribing', { progress: 0.43 }),
    meta('m-20261210-101500-e5f6', 'Design review', 36e5 * 31, 3480000, 'analyzing'),
    meta('p-7a1c9e22', 'Voice note from the car', 36e5 * 40, 312000, 'queued', { source: 'phone', channels: ['phone'] }),
    meta('m-20261208-140000-0789', 'Board prep', 36e5 * 80, 1980000, 'failed', { error: 'too-long' }),
  ];
  const analysis = { title_suggestion: 'Weekly product sync', language: 'en',
    summary: 'The team reviewed the Meetings launch plan. Recording works on macOS and the speech model download is the remaining risk.\n\nThe phone app will upload recordings after Phase 1; transcripts stay read-only there.',
    decisions: [{ text: 'Ship Meetings to macOS only in the first release.', at: 312 }, { text: 'Keep audio forever until a retention setting exists.', at: 905 }],
    action_items: [{ id: 'a1', text: 'Write the release notes for Meetings', owner: 'Ayse', due: '2026-12-15', at: 1210 }, { id: 'a2', text: 'Test System Audio permission on a clean Mac', owner: 'Me', at: 1544 }, { id: 'a3', text: 'Ask legal about the recording notice', at: 2010 }],
    open_questions: [{ text: 'Should the phone be able to start a Mac recording?', at: 2300 }], topics: ['launch', 'macOS'] };
  /** Mirrors the real handlers: unknown and busy meetings refuse edits. */
  const mockEditable = (id) => { const m = /** @type {any} */ (metas.find((x) => x.id === id)); if (!m) return { res: Promise.resolve({ ok: false, error: 'unknown' }) }; if (['queued', 'transcribing', 'diarizing', 'analyzing', 'recording', 'paused', 'uploading'].includes(m.state)) return { res: Promise.resolve({ ok: false, error: 'busy' }) }; return { m }; };
  const transcript = { v: 1, model: 'large-v3', lang: 'en', segments: [seg(1, 'mic', 4, 'Okay, let us start with the launch plan.'), seg(2, 'system', 12, 'Recording is working on my side, the model download is the open point.'), seg(3, 'mic', 24, 'Then we ship macOS only first.'), seg(4, 'system', 31, 'Agreed, the phone can come later.')] };
  /** @type {any} */ let rec = q.has('recording') ? { recording: true, id: 'm-live', elapsedMs: 751000, paused: false, system: 'ok', channels: ['mic', 'system'] } : { recording: false };
  if (rec.recording) metas.unshift(meta('m-live', 'Customer call', 0, 0, 'recording'));
  const subs = { change: [], state: [], level: [] };
  const sub = (k) => (fn) => { subs[k].push(fn); return () => { subs[k] = subs[k].filter((f) => f !== fn); }; };
  const emit = (k, v) => subs[k].forEach((f) => f(v));
  if (rec.recording) setInterval(() => { rec = { ...rec, elapsedMs: rec.elapsedMs + 1000 }; emit('state', rec); emit('level', { mic: -22 + Math.sin(Date.now() / 300) * 12, system: -34 + Math.sin(Date.now() / 450) * 14 }); }, 200);
  let settings = { model: 'large-v3', lang: 'auto', prompt: '', analysisModel: 'sonnet' };
  window.agentOffice.meetings = {
    list: () => Promise.resolve(structuredClone(metas)),
    get: (id) => { const m = metas.find((x) => x.id === id); return Promise.resolve(m ? structuredClone({ meta: m, transcript: m.state === 'ready' ? transcript : null, analysis: m.state === 'ready' ? analysis : null, screen: m.state === 'ready' ? [{ t: 0, text: 'Meetings launch plan\nQ4 roadmap' }, { t: 312, text: 'Release checklist\n- macOS first\n- speech model download' }, { t: 905, text: 'Retention settings (draft)' }] : [], qa: m.state === 'ready' ? [{ q: 'Who owns the release notes?', a: 'Ayse owns them, due on the 15th [20:10].', at: now }] : [] }) : null); },
    start: () => Promise.resolve({ ok: true, id: 'm-live' }), stop: () => Promise.resolve(), screenOff: () => Promise.resolve({ ok: true }), pause: () => Promise.resolve(), resume: () => Promise.resolve(),
    rename: (id, title) => { const m = metas.find((x) => x.id === id); if (m) m.title = title; return Promise.resolve({ ok: true }); },
    setSpeakerNames: (id, map) => { const m = /** @type {any} */ (metas.find((x) => x.id === id)); if (m) { const next = { ...m.speakerNames }; for (const [k, v] of Object.entries(map || {})) { const name = String(v ?? '').replace(/\s+/g, ' ').trim(); if (name) next[k] = name; else delete next[k]; } m.speakerNames = next; } return Promise.resolve({ ok: true }); },
    rediarize: (id, count) => { const m = /** @type {any} */ (mockEditable(id)); if (m.res) return m.res; for (const s of /** @type {any[]} */ (transcript.segments)) if (s.spkManual > 0) delete s.spkManual; m.m.speakerCount = Number(count) || undefined; m.m.excludedSpeakers = []; m.m.analysisStale = true; return Promise.resolve({ ok: true }); },
    setExcludedSpeakers: (id, list) => { const e = /** @type {any} */ (mockEditable(id)); if (e.res) return e.res; if (!Array.isArray(list)) return Promise.resolve({ ok: false, error: 'invalid' }); e.m.excludedSpeakers = [...new Set(list.filter((n) => Number.isInteger(n) && n > 0 && n <= 12))]; e.m.analysisStale = true; return Promise.resolve({ ok: true }); },
    setSegmentSpeaker: (id, index, spk, start) => { const e = /** @type {any} */ (mockEditable(id)); if (e.res) return e.res; const seg = /** @type {any} */ (transcript.segments[index]); if (!seg) return Promise.resolve({ ok: false, error: 'invalid' }); if (seg.start !== start) return Promise.resolve({ ok: false, error: 'mismatch' }); if (spk === null) delete seg.spkManual; else if (spk === -1 || (Number.isInteger(spk) && spk >= 1 && spk <= 12)) seg.spkManual = spk; else return Promise.resolve({ ok: false, error: 'invalid' }); e.m.analysisStale = true; return Promise.resolve({ ok: true }); },
    mergeSpeakers: (id, from, to) => { const e = /** @type {any} */ (mockEditable(id)); if (e.res) return e.res; if (!(from >= 1 && to >= 1 && from !== to)) return Promise.resolve({ ok: false, error: 'invalid' }); for (const s of /** @type {any[]} */ (transcript.segments)) if (s.ch === 'system' && s.spkManual !== -1 && (s.spkManual > 0 ? s.spkManual : s.spk) === from) s.spkManual = to; e.m.excludedSpeakers = (e.m.excludedSpeakers || []).filter((n) => n !== from); e.m.analysisStale = true; return Promise.resolve({ ok: true }); },
    setSpeakers: (id, map) => { const m = metas.find((x) => x.id === id); if (m) for (const [k, v] of Object.entries(map || {})) { if (String(v ?? '').trim()) m.speakers[k] = v; else delete m.speakers[k]; } return Promise.resolve({ ok: true }); },
    remove: (id) => { const i = metas.findIndex((x) => x.id === id); if (i >= 0) metas.splice(i, 1); return Promise.resolve({ ok: true }); },
    exportMd: () => Promise.resolve({ ok: true }), ask: (id, qq) => Promise.resolve({ ok: true, a: `Mock answer to "${qq}" [00:12].` }),
    sendItem: (id, itemId, project) => { const m = metas.find((x) => x.id === id); if (m) m.sentItems[itemId] = { project, taskId: 't-mock', status: 'queued', at: Date.now() }; return Promise.resolve({ ok: true, taskId: 't-mock', status: 'queued' }); },
    reanalyze: (id) => { const m = /** @type {any} */ (metas.find((x) => x.id === id)); if (m) m.analysisStale = false; return Promise.resolve({ ok: true }); }, retranscribe: () => Promise.resolve({ ok: true }), reveal: () => Promise.resolve({ ok: true }),
    audioUrl: (id, ch) => `ao-meet://${id}/${ch}`, watchLevels: () => Promise.resolve(),
    model: { status: () => Promise.resolve({ models: { 'large-v3': { present: !q.has('noModel'), size: 3.1e9 } }, vad: { present: true } }), download: () => Promise.resolve({ ok: true }), remove: () => Promise.resolve({ ok: true }) },
    settings: () => Promise.resolve({ ...settings }), setSettings: (p) => { settings = { ...settings, ...p }; return Promise.resolve({ ...settings }); },
    onChange: sub('change'), onState: (fn) => { const off = sub('state')(fn); setTimeout(() => fn(rec), 0); return off; }, onLevel: sub('level'),
  };
  // The Studio Meetings page is rendered by mountHq() (hq-board.js), which is skipped when window.agentOffice.hq is missing;
  // without this the board area is never created and the Meetings row leaves the main pane blank.
  if (!window.agentOffice.hq) {
    const hv = { board: { tasks: [], requests: [] }, settings: { enabled: true }, running: false, stopped: false, remotes: [] };
    const hok = () => Promise.resolve(structuredClone(hv));
    window.agentOffice.hq = { get: hok, open: hok, setSettings: hok, cancel: hok, resume: hok, onBoard: () => () => {}, remoteOp: () => Promise.resolve({ ok: true }), openFolder: () => {} };
  }
}
// ?routines: the routine list and editor (v3.47), with the staff a project routine may name (v3.83 amendment)
if (q.has('routines')) {
  const rv = { routines: [], cfg: { quiet: null, dailyCap: 48 }, runs: [], next: {}, problems: {}, held: [], remotes: [],
    projects: projects.map((p) => ({ id: p.id, name: p.name, engine: 'claude' })), staff: [] };
  const v = () => {
    rv.staff = mockStaff.map((m) => ({ id: m.id, name: m.name, projects: m.projects === 'all' ? projects.map((p) => p.id) : m.projects }));
    return Promise.resolve(structuredClone(rv));
  };
  window.agentOffice.routines = {
    get: v, onChange: listeners().add, preview: () => Promise.resolve([Date.now() + 3600e3, Date.now() + 86400e3]),
    save: (r) => { const id = r.id || `rt${String(rv.routines.length + 1).padStart(8, '0')}`; rv.routines = [...rv.routines.filter((x) => x.id !== id), { ...r, id }]; return Promise.resolve({ ok: true, id, view: structuredClone(rv) }); },
    runNow: () => Promise.resolve({ view: structuredClone(rv) }), setPaused: v, remove: v, markRead: v, setCfg: v, approve: v, summary: () => Promise.resolve(''),
  };
}
// ?staff: three members in two departments
if (q.has('staff') && projects.length >= 3) mockStaff.push(
  { id: 's-a1a1a1', name: 'Ayşe', role: { preset: 'erp-odoo' }, department: 'Geliştirme', accountId: 'is', projects: [projects[0].id, projects[1].id] },
  { id: 's-b2b2b2', name: 'Mert', role: { preset: 'qa' }, department: 'Geliştirme', projects: 'all' },
  { id: 's-c3c3c3', name: 'Deniz', role: { preset: 'devops' }, department: 'Operasyon', projects: [projects[1].id] },
);
// ?staff: Ayşe has a desk at work in the first project, Mert an idle one in the second
if (q.has('staff') && projects.length >= 3) {
  for (const [pi, sid, st] of /** @type {[number, string, string][]} */ ([[0, 's-a1a1a1', 'busy'], [1, 's-b2b2b2', 'idle']])) {
    const p = /** @type {any} */ (projects[pi]);
    p.tabs = [...(p.tabs || []), { n: 7 + pi, staffId: sid }];
    const id = `${p.id}:${7 + pi}`;
    running.set(id, true);
    mockDesks.set(id, { id, projectId: p.id, n: 7 + pi, staffId: sid, state: st });
  }
}

// ?studio: a minimal Studio API so mountStudio() runs in the browser mock (the real one is main's studio:* IPC).
if (q.has('studio') && !window.agentOffice.studio) {
  const mkProject = (/** @type {string} */ id, /** @type {string} */ name, /** @type {boolean} */ active) => ({ id, name, group: '', account: 'Default', dir: `/Users/me/Projects/${name}`, dirMissing: false, engine: 'claude', home: '', active, attention: null, running: [], recent: [], closed: [] });
  window.agentOffice.studio = {
    sessions: () => Promise.resolve({ experience: experienceSetting, user: { name: 'You', email: 'you@example.com', account: 'Default' }, projects: [mkProject('p1', 'agent-office', true), mkProject('p2', 'shop-api', false)] }),
    setSessionPin: () => Promise.resolve({ ok: true }), renameSession: () => Promise.resolve({ ok: true, name: '' }),
    stopTasks: () => Promise.resolve({ ok: true, stopped: 0 }), runningCount: () => Promise.resolve(0),
    workerRead: () => Promise.resolve({ gone: true }), open: () => Promise.resolve({ ok: true }),
  };
}
