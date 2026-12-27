// A narrow bridge to the renderer: window.agentOffice (see CONTRACT.md).
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Passes all of the channel's arguments to the callback; the returned function unsubscribes.
const listen = (ch) => (cb) => {
  const h = (_e, ...args) => cb(...args);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('agentOffice', {
  platform: process.platform,                           // 'darwin' | 'linux' | 'win32': the title bar and shortcuts follow it
  // home folder (from main, v3.18): the title bar writes it as ~; a sandboxed preload has no os module
  home: (process.argv.find((a) => a.startsWith('--agent-office-home=')) || '').slice('--agent-office-home='.length) || null,
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    add: () => ipcRenderer.invoke('projects:add'),
    remove: (id) => ipcRenderer.invoke('projects:remove', id),
    move: (id, order, group) => ipcRenderer.invoke('projects:move', id, order, group),   // v3.142 Studio drag and drop: new id order + the project's group → { ok }
    setRemoteGroup: (key, group) => ipcRenderer.invoke('projects:setRemoteGroup', key, group),   // v3.183 remote project (machine:project key) into a group ('' = none) → { ok }
    setPinned: (id, pin) => ipcRenderer.invoke('projects:setPinned', id, pin),   // Studio pin / unpin → { ok }
    setGroupColor: (name, colorId) => ipcRenderer.invoke('projects:setGroupColor', name, colorId),   // v3.182 '' = no color → { ok }
    renameGroup: (from, to) => ipcRenderer.invoke('projects:renameGroup', from, to),     // v3.142 '' as `to` ungroups → { ok }
    setGroup: (id, group) => ipcRenderer.invoke('projects:setGroup', id, group),   // v3.86 the PROJECTS list's group ('' = none)
    setActive: (id) => ipcRenderer.invoke('projects:setActive', id),
    sleepNow: (id, op) => ipcRenderer.invoke('projects:sleepNow', id, op),   // v3.171 'sleep' | 'wake' → { ok, reason? } (reason: engine | draft | permission | busy)
    setAccount: (id, accountId) => ipcRenderer.invoke('projects:setAccount', id, accountId),
    setChrome: (id, value) => ipcRenderer.invoke('projects:setChrome', id, value),   // true | false | null (app-wide setting); { restarted: pty ids }
    setManager: (id, value) => ipcRenderer.invoke('projects:setManager', id, value),   // true | false | null (global setting); { restarted: pty ids } (v3.10)
    setBossModel: (id, value) => ipcRenderer.invoke('projects:setBossModel', id, value), // 'sonnet' | 'opus' | 'haiku' | null (Auto); { restarted: pty ids } (v3.27)
    runningModel: (id) => ipcRenderer.invoke('projects:runningModel', id), // the model the project's GUI chat runs now ('' if none)
    effectiveModel: (id) => ipcRenderer.invoke('projects:effectiveModel', id), // what Auto runs on: { model, family, source, manager } | null (v3.53)
    setAgentModel: (id, value) => ipcRenderer.invoke('projects:setAgentModel', id, value), // 'sonnet' | 'haiku' | 'opus' | null (Auto); { restarted: pty ids } (v3.14)
    setContextCap: (id, value) => ipcRenderer.invoke('projects:setContextCap', id, value), // 100000 | 150000 | 200000 | 300000 | 400000 | 1000000 | null (Auto = 200000); { restarted: pty ids } (v3.15, v3.127)
    setSubagentPacks: (id, value) => ipcRenderer.invoke('projects:setSubagentPacks', id, value), // null | 'boss' | [pack ids]; id null = app-wide; { restarted }
    setSkillPacks: (id, values) => ipcRenderer.invoke('projects:setSkillPacks', id, values), // { [packId]: 'inherit' | 'on' | 'off' } in one call; { restarted } (v3.45)
    setSavings: (id, value) => ipcRenderer.invoke('projects:setSavings', id, value), // 'off' | 'normal' | 'strict'; { restarted: pty ids } (v3.20)
    setBackup: (id, value) => ipcRenderer.invoke('projects:setBackup', id, value), // null (none) | 'auto' | account id (v3.17)
    setLimitModel: (id, value) => ipcRenderer.invoke('projects:setLimitModel', id, value), // null (next model below) | 'none' | model id (v3.111)
    setDelegates: (id, ids) => ipcRenderer.invoke('projects:setDelegates', id, ids), // string[] of other account ids the boss may delegate to (v3.56)
    setEngine: (id, value) => ipcRenderer.invoke('projects:setEngine', id, value), // 'agy' | 'commandcode' | null (Claude Code); { restarted: pty ids }, every tab fresh, or { restarted: [], refused } when a tab is working (v3.22, v3.25)
    setProjectFiles: (id, value) => ipcRenderer.invoke('projects:setProjectFiles', id, value), // true | false; { restarted, written, removed, refused } (v3.38)
    setMcpOnly: (id, names) => ipcRenderer.invoke('projects:setMcpOnly', id, names), // string[] | null (all); { restarted }
    setShareMcp: (id, value) => ipcRenderer.invoke('projects:setShareMcp', id, value), // true | false; { restarted } (v3.128)
    setEconomy: (id, value) => ipcRenderer.invoke('projects:setEconomy', id, value), // 'inherit' | 'on' | 'off'; { restarted } (v3.133)
    setBudget: (id, value) => ipcRenderer.invoke('projects:setBudget', id, value), // { daily?, weekly?, unit: 'tokens' | 'usd' } | null; { ok, budget } (v3.133)
    budgetAct: (id, action) => ipcRenderer.invoke('budget:act', id, action), // 'raise' | 'ignore' (today); { ok, budget } (v3.133)
    setAutoApprove: (id, value) => ipcRenderer.invoke('projects:setAutoApprove', id, value), // true | false; { restarted: pty ids } (v3.71)
    setAutoDevelop: (id, value) => ipcRenderer.invoke('projects:setAutoDevelop', id, value), // true | false | null (default)
    setSkipPermissions: (id, value) => ipcRenderer.invoke('projects:setSkipPermissions', id, value), // true | false; { restarted: pty ids } (v3.72)
    exportSession: (id, sid) => ipcRenderer.invoke('projects:exportSession', id, sid),   // Studio menus: "Move Session…" (the Office menu's exportSession)
    importSession: () => ipcRenderer.invoke('projects:importSession'),   // Studio menus: "Open Session File…"
    openFolder: (id) => ipcRenderer.invoke('projects:openFolder', id),   // opens the project's folder in the file manager → boolean
    menu: (id) => ipcRenderer.invoke('projects:menu', id),   // right click: native menu (move the session to another computer, v3.4)
    onChange: listen('projects:changed'),
    onReveal: listen('studio:reveal-project'),   // a clicked notification: the project id to bring into view in the Studio list
    rename: (id, name) => ipcRenderer.invoke('projects:rename', id, name),   // v3.200 the display name only (1-80 chars)
    relink: (id) => ipcRenderer.invoke('projects:relink', id),   // pick a new folder for the project -> { ok, dir, copied } | { ok:false, error|canceled }
    onRelinkStart: listen('projects:relinkStart'),   // the classic sidebar's native menu Change folder… → the shared relink flow
    onRemoveStart: listen('projects:removeStart'),   // the classic sidebar's native menu Delete → confirm, then remove
    onRenameStart: listen('projects:renameStart'),   // the classic sidebar's native menu → inline name box
  },
  skillPacks: {   // contract v3.45: bundled skill packs (Claude Code only)
    list: (projectId) => ipcRenderer.invoke('skillPacks:list', projectId),   // { packs: [{ id, name, license, skills, defaultOn, paidApi, managerOff, repo, sha, on, project, active, owned, ownedSkills }] }
    set: (id, on) => ipcRenderer.invoke('skillPacks:set', id, on),   // global on/off → { restarted }
  },
  mcp: {   // contract v3.44: one MCP list; the token goes in, never out
    guard: (projectId) => ipcRenderer.invoke('mcp:guard', projectId),   // { thrashing, compacts, toolCount, failed: [{ name, status }] } | null
    onGuard: listen('mcp:guard'),
    list: (projectId) => ipcRenderer.invoke('mcp:list', projectId),   // { servers: [{ name, source, type, host, readOnly, id?, scope?, hasToken?, approved?, shadowed? }] }
    add: (form) => ipcRenderer.invoke('mcp:add', form),   // remote { name, url, type: 'http' | 'sse', token?, scope } | stdio { name, type: 'stdio', command, args: string[], env: {k: v}, scope }; scope: 'all' | projectId | projectId[] (v3.82) → { ok, restarted } | { ok: false, error }
    get: (id) => ipcRenderer.invoke('mcp:get', id),   // v3.69 → { ok, server: remote { id, name, type, url, urlHidden?, scope, hasToken } | stdio { id, name, type, command, args, env, scope } } (never the token)
    update: (id, form) => ipcRenderer.invoke('mcp:update', id, form),   // v3.69 the add form plus clearToken?; blank token/url keep the stored ones → { ok, restarted } | { ok: false, error }
    getFile: (projectId, where, name) => ipcRenderer.invoke('mcp:getFile', projectId, where, name),   // v3.69 a server in Claude Code's files → { ok, server: { name, type, url, urlHidden?, headers: {k: MASK} | command, args, env: {k: MASK}, where } } (values masked)
    updateFile: (projectId, where, name, form) => ipcRenderer.invoke('mcp:updateFile', projectId, where, name, form),   // v3.69 edits that entry in that file; a MASK value or blank url keeps the stored one → { ok, name } | { ok: false, error }
    remove: (id) => ipcRenderer.invoke('mcp:remove', id),   // → { ok, restarted } | { ok: false, error: 'unknown' }
    apps: () => ipcRenderer.invoke('mcp:apps'),   // v3.82 → { servers: [{ id, name, type, host, scope: 'all' | projectId | projectId[], hasToken }] }
    scope: (id, scope) => ipcRenderer.invoke('mcp:scope', id, scope),   // v3.82 scope: 'all' | projectId[] → { ok, restarted } | { ok: false, error: 'unknown' | 'scope' | 'name-used' }
  },
  // v3.83 team: staff kept in Agent Office (never in a project folder); team mode is prefs.teamMode
  team: {
    chats: () => ipcRenderer.invoke('team:chats'),   // Phase 3c → [{ id, name, role, avatar, preview, at, running }]
    open: (staffId) => ipcRenderer.invoke('team:open', staffId),   // starts the member chat line (pty `team:<id>`)
  },
  staff: {
    list: () => ipcRenderer.invoke('staff:list'),           // → { teamMode, presets: RoleDef[], staff: Staff[] }
    save: (form) => ipcRenderer.invoke('staff:save', form), // add (no id) or edit → { ok, member } | { ok: false, error: 'name' | 'role' | 'name-used' | 'too-many' | 'state' }
    avatarPick: () => ipcRenderer.invoke('staff:avatar-pick'),   // Phase 1 avatars: file picker → { ok, hash } | { ok: false, error }
    avatarData: (hash) => ipcRenderer.invoke('staff:avatar-data', hash),   // → data URL or ''
    remove: (id) => ipcRenderer.invoke('staff:remove', id), // → { ok } | { ok: false, error: 'unknown' }
    desk: (projectId, staffId) => ipcRenderer.invoke('staff:desk', projectId, staffId),   // v3.83 opens (and starts) the member's desk → { ok, id } | { ok: false, error }
    personal: (staffId) => ipcRenderer.invoke('staff:personal', staffId),   // v3.83 amendment: opens the member's personal workspace desk (made on first use)
    desks: () => ipcRenderer.invoke('staff:desks'),         // → [{ id, projectId, n, staffId, state: 'busy' | 'idle' | 'asleep' | 'off' }]
    onDesks: listen('staff:desks'),                         // the same list when it changes
    setParallel: (projectId, on) => ipcRenderer.invoke('projects:setParallel', projectId, on),   // several desks at once, each in its own worktree
  },
  // v3.85 mail: accounts (passwords and tokens go in, never out) and the outbox; sending is only mail.send, the person's click
  mail: {
    accounts: () => ipcRenderer.invoke('mail:accounts'),            // → { accounts: [{ id, label, provider, address, imap?, smtp?, user?, clientId?, tenant?, hasSecret }], encryption }
    save: (form) => ipcRenderer.invoke('mail:save', form),          // Gmail / IMAP add or edit (password: blank keeps it) → { ok, account } | { ok: false, error }
    setSessionsAccess: (id, key, on) => ipcRenderer.invoke('mail:setSessionsAccess', id, key === 'reply' ? 'reply' : 'read', on === true), // per account: sessions may read / reply → { ok } | { ok: false, error }
    setSessions: (id, on) => ipcRenderer.invoke('mail:setSessions', id, on === true), // any provider: let agents in the person's own sessions draft from it → { ok } | { ok: false, error }
    remove: (id) => ipcRenderer.invoke('mail:remove', id),          // the account, its secret, and every member's access to it
    test: (id) => ipcRenderer.invoke('mail:test', id),              // log in and list one → { ok } | { ok: false, error }
    m365Start: (form) => ipcRenderer.invoke('mail:m365Start', form), // { clientId, tenant?, label? } → { ok, userCode, verificationUri } | { ok: false, error }
    m365Cancel: () => ipcRenderer.invoke('mail:m365Cancel'),
    onM365: listen('mail:m365'),                                     // the sign-in's end: { ok, address } | { ok: false, error }
    onAccounts: listen('mail:accounts'),
    outbox: () => ipcRenderer.invoke('mail:outbox'),                 // → { drafts, pending }
    onOutbox: listen('mail:outbox'),
    edit: (id, form) => ipcRenderer.invoke('mail:edit', id, form),   // the person's changes to a pending draft
    send: (id) => ipcRenderer.invoke('mail:send', id),               // the one way a mail leaves → { ok } | { ok: false, error }
    discard: (id) => ipcRenderer.invoke('mail:discard', id),
    retry: (id, confirmUnknown) => ipcRenderer.invoke('mail:retry', id, confirmUnknown === true),
  },
  // v3.84 the person's own roles (listed with the presets in staff.list) and the role wizard
  roles: {
    save: (form) => ipcRenderer.invoke('roles:save', form),   // { id?, name, short?, department?, description, brief, writesCode, skillPacks, tools } → { ok, role } | { ok: false, error: 'name' | 'brief' | 'name-used' | 'too-many' | 'state' }
    remove: (id) => ipcRenderer.invoke('roles:remove', id),   // members using it keep it as their own role → { ok } | { ok: false, error: 'unknown' | 'state' }
    wizard: (req) => ipcRenderer.invoke('roles:wizard', req), // { messages: [{ who: 'user' | 'wizard', text }], lang } → { ok, say, questions, role? } | { ok: false, error: 'busy' | 'empty' | 'no-claude' | 'timeout' | 'failed' }
  },
  tabs: {
    add: (projectId, mode) => ipcRenderer.invoke('tabs:add', projectId, mode),   // mode: 'same' | 'worktree' | undefined (menu)
    close: (projectId, n) => ipcRenderer.invoke('tabs:close', projectId, n),    // { closed, restarted? }
    titles: (projectId) => ipcRenderer.invoke('tabs:titles', projectId),       // { [n]: { sessionId, title } } of the running tabs
  },
  accounts: {
    list: () => ipcRenderer.invoke('accounts:list'),
    add: (label) => ipcRenderer.invoke('accounts:add', label),
    rename: (id, label) => ipcRenderer.invoke('accounts:rename', id, label),
    setShare: (id, on) => ipcRenderer.invoke('accounts:setShare', id, on),   // use Default's plugins, skills, MCP servers (v3.6)
    remove: (id) => ipcRenderer.invoke('accounts:remove', id),
    onChange: listen('accounts:changed'),
    onFallback: listen('account:fallback'),             // v3.17: { projectId, kind: 'switched' | 'returned' | 'stuck', text, from?, to?, ptyIds?, reason? }
    refreshAuth: (id) => ipcRenderer.invoke('accounts:refreshAuth', id),
    login: (id) => ipcRenderer.invoke('accounts:login', id),
    logout: (id) => ipcRenderer.invoke('accounts:logout', id),
  },
  // v3.24: Antigravity's single login in the Accounts section (AgyAuth of src/agy-auth.js); the pty is 'login:agy'
  agy: {
    auth: (refresh) => ipcRenderer.invoke('agy:auth', refresh),
    login: () => ipcRenderer.invoke('agy:login'),
    onAuth: listen('agy:auth'),
  },
  // v3.30: Command Code's single login in the Accounts section (CmdAuth of src/cmd-auth.js); the pty is 'login:cmd'
  cmd: {
    auth: (refresh) => ipcRenderer.invoke('cmd:auth', refresh),
    login: () => ipcRenderer.invoke('cmd:login'),
    onAuth: listen('cmd:auth'),
  },
  // v3.40: OpenCode's logins in the Accounts section (OcAuth of src/oc-auth.js); the pty is 'login:oc'.
  // login(mode): 'console' (normal: device code, the default), 'auth' (one provider, OAuth or API key) or 'logout'.
  // Not logged in is normal: free models need none.
  oc: {
    auth: (refresh) => ipcRenderer.invoke('oc:auth', refresh),   // { installed, state: 'in' | 'out' | 'missing', major: number | null, providers?: [{ id, type }] }
    login: (mode) => ipcRenderer.invoke('oc:login', mode),
    onAuth: listen('oc:auth'),
  },
  pty: {
    write: (id, d) => ipcRenderer.send('pty:write', id, d),
    resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    onData: listen('pty:data'),
    onExit: listen('pty:exit'),
    restart: (id) => ipcRenderer.send('pty:restart', id),
    wake: (id) => ipcRenderer.send('pty:wake', id),     // the tab is shown: a sleeping claude starts
    shown: (id) => ipcRenderer.send('pty:shown', id),   // v3.47 the tab on screen changed ('' = none)
    onReloaded: listen('pty:reloaded'),                 // v3.11: restarted in its session because its MCP servers changed
    onSleep: listen('pty:sleep'),                       // an idle background claude was ended to save memory
  },
  // v3.80 chat view: a Claude Code tab's conversation read from its transcript; a message is typed into the tab
  file: {   // Studio chat file links (src/file-links.mjs): paths in messages, only ones that exist
    stat: (path) => ipcRenderer.invoke('file:stat', path),   // → null | { kind: 'file'|'dir', size, name, ext, open, reveal, card }
    open: (path) => ipcRenderer.invoke('file:open', path),   // default app → 'ok' | 'gone' | 'refused' (executables, scripts) | 'failed' | 'denied'
    reveal: (path) => ipcRenderer.invoke('file:reveal', path),   // Show in Finder → 'ok' | 'gone' | 'denied'
  },
  chat: {
    older: (id, head) => ipcRenderer.invoke('chat:older', id, head),   // → { items, head, done }: the page before `head`
    read: (id, cursor) => ipcRenderer.invoke('chat:read', id, cursor),   // → { unsupported } | { sid, cursor, items, reset, more }
    abortVoice: (id) => ipcRenderer.invoke('chat:abortVoice', id),   // the voice conversation gave up waiting: drops the chat's pending voice turns (nothing is interrupted)
    send: (id, text, images, opts) => ipcRenderer.invoke('chat:send', id, text, images, opts),   // opts { voice: true } adds the hidden [voice-mode] instruction (GUI chats); → 'ok' | why not ('empty', 'not-running', 'permission', 'draft', 'locked', …); v3.109 images: [{ type, data (base64) }] ≤ 5, ≤ 5 MB each ('too-many-images', 'image-type', 'image-size', 'image-save')
    account: (id) => ipcRenderer.invoke('chat:account', id),   // → { id, label } | null: the Claude account this chat tab runs on (auto sign-in after an expired login)
    bash: (id, command, runId) => ipcRenderer.invoke('chat:bash', id, command, runId),   // v3.154 run a "!" / Run-button command in the project folder → 'ok' | 'refused' | 'busy' | 'bad' | 'no-folder' | 'not-running'
    bashStop: (runId) => ipcRenderer.invoke('chat:bashStop', runId),   // → 'ok' | 'gone'
    onBash: listen('chat:bash'),   // { id, runId, start, command, cwd } | { id, runId, stream, text } | { id, runId, done, code, killed, error }
    keys: (id, steps, expect) => ipcRenderer.invoke('chat:keys', id, steps, expect),     // expect: the key of the menu the card shows; a menu answer: ['2'] | ['3', { text }, '\r'] | ['\x1b'] …; → 'ok' | why not
    commands: (id) => ipcRenderer.invoke('chat:commands', id),           // the "/" list → [{ name, description, source, ui? }]
    files: (id, query) => ipcRenderer.invoke('chat:files', id, query),   // v3.109 the "@" list → [{ path, insert }] (the tab's project files)
    reveal: (id, path) => ipcRenderer.invoke('chat:reveal', id, path),
    openFile: (id, path, how) => ipcRenderer.invoke('chat:openFile', id, path, how),   // v3.121 a chip: how 'open' | 'reveal' → 'ok' | 'shown' (would run code: shown instead) | 'gone' | 'refused' (not attached in this tab) | 'outside'
    attach: (id, paths) => ipcRenderer.invoke('chat:attach', id, paths),   // v3.121 files dropped or pasted into the composer: their chips may open → count   // v3.109 Show in Finder → 'ok' | 'gone' (v3.113 its nearest folder shown) | 'outside' (only inside the tab's or project's folder)
    pick: (id, wantImages, kind) => ipcRenderer.invoke('chat:pick', id, wantImages, kind),   // v3.113 attach button: native file picker → null | { paths: string[], images: [{ type, data (base64), path }] }
    // v3.108 GUI chat: read also returns gui: null | { asks: [{ id, kind, tool, name, detail, questions?, plan?, since }], live: { busy, text, tool } }
    answer: (id, askId, answer) => ipcRenderer.invoke('chat:answer', id, askId, answer),   // answer: { allow, message?, answers? } → 'ok' | 'gone' | 'bad-answer' | 'locked' | 'not-running'
    agents: (id) => ipcRenderer.invoke('chat:agents', id),               // v3.115 the tab's sub-agents → [{ id, toolUseId, description, type, state: 'running' | 'done' | 'stopped', tool, detail, toolCount, at }]
    agent: (id, agentId, cursor) => ipcRenderer.invoke('chat:agent', id, agentId, cursor),   // v3.115 one sub-agent's conversation → readChat's result | { gone }
    setting: (id, key, value) => ipcRenderer.invoke('chat:setting', id, key, value),
    startModels: (projectId) => ipcRenderer.invoke('studio:models', projectId),   // v3.120 the start screen's models for the project's account → { models: [{ value, label, description, resolved }], loading }
    // (setting) v3.121 key 'model' | 'mode' → 'ok' | 'not-running' | 'busy' | 'bad' | 'gone' | 'locked' (mode of a skip-permissions or desk session) | 'error:<message>'
    interrupt: (id) => ipcRenderer.invoke('chat:interrupt', id),         // stop the running turn → 'ok' | 'not-running'
    sessions: (id) => ipcRenderer.invoke('chat:sessions', id),           // v3.118 /resume in a GUI chat tab: the project's sessions → [{ id, title, prompt, branch, at, size }]
    resume: (id, sid) => ipcRenderer.invoke('chat:resume', id, sid),     // v3.118 continue one of them in this tab → 'moved' | 'busy:<why>' | 'gone' | 'locked' | 'not-running' | 'unsupported'
    rename: (id, name) => ipcRenderer.invoke('chat:rename', id, name),   // v3.120 Studio header rename → 'ok' (a GUI chat ran /rename) | 'terminal' (type it with chat.send) | 'not-running' | 'locked' | 'bad'
    command: (id, text) => ipcRenderer.invoke('chat:command', id, text),   // v3.117 a command with a screen of its own → 'moved' (its terminal) | 'terminal' (send it with chat.send) | 'busy:<why>' | 'locked' | 'not-running' | 'unsupported' | 'bad-command'
    mode: (id, mode) => ipcRenderer.invoke('chat:mode', id, mode),       // 'terminal' | 'gui' → 'ok' (view only) | 'moved' (restarted in that mode) | 'busy:<why>' (v3.116) | 'locked' | 'unsupported'
    commandGo: (id) => ipcRenderer.invoke('chat:commandGo', id),         // v3.117 its prompt box is on screen: type the waiting command → 'typed' | 'wait' | 'gone'
    onMoved: listen('chat:moved'),                                       // a tab restarted in the other mode (its terminal starts over)
  },
  work: {
    continueTab: (id) => ipcRenderer.invoke('work:continueTab', id), // v3.146 Continue an interrupted tab → 'ok' | 'none' | 'not-running'
    resumeUnfinished: () => ipcRenderer.invoke('work:resumeUnfinished'), // v3.8: { resumed: [{ id, name }], skipped: [{ id, name }] }
    onResumed: listen('work:resumed'),                  // the same result after the menu item
  },
  sidebar: {
    onToggle: listen('sidebar:toggle'),                 // the View menu's Show / Hide sidebar (Ctrl/Cmd+Shift+B)
  },
  scene: {
    onToggle: listen('scene:toggle'),                   // the View menu's Hide / Show office
    sendHidden: (hidden) => ipcRenderer.send('scene:hidden', Boolean(hidden)), // keeps the menu label current
  },
  clipboard: {
    hasImage: () => ipcRenderer.invoke('clipboard:hasImage'),
    write: (text) => ipcRenderer.invoke('clipboard:write', text),
    read: () => ipcRenderer.invoke('clipboard:read'),   // { hasImage, text, files, dirs }
    onPaste: listen('edit:paste'),                      // the menu's Paste (⌘V; Ctrl+Shift+V on Linux and Windows)
    nativePaste: () => ipcRenderer.send('edit:nativePaste'), // outside the terminal: normal paste
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  // v3.123 What's new after an update: [{ version, items }] newest first (items as in app/whats-new/<version>.json)
  deps: {   // first-run setup: { platform, found: [{ id, found, version, path }], missing: [id] }
    check: () => ipcRenderer.invoke('deps:check'),
    install: () => ipcRenderer.invoke('deps:install'),   // → { ok, results } | { ok: false, busy }; progress comes as onEvent
    onNeeded: listen('deps:needed'),                     // at start when something is missing (+ auto: install without asking)
    onEvent: listen('deps:event'),                       // { tool?, status: plan|running|waiting|done|failed|manual|finished, log?, step?, url? }
  },
  whatsNew: {
    pending: () => ipcRenderer.invoke('whatsNew:pending'),   // what this start shows, once; [] afterwards
    all: () => ipcRenderer.invoke('whatsNew:all'),           // every version up to the running one
    onOpen: listen('whatsNew:open'),                         // Help → What's new
  },
  update: {
    state: () => ipcRenderer.invoke('update:state'),   // { version, ready }
    onReady: listen('update:ready'),                    // downloaded version number
    install: () => ipcRenderer.send('update:install'),
  },
  // Meetings (contract v3.216): record, transcribe and analyze meetings. Shape frozen in the Meetings spec section 2.6.
  meetings: {
    list: () => ipcRenderer.invoke('meetings:list'),                         // [{ id, title, createdAt, durationMs, source, state, progress, error, channels }]
    get: (id) => ipcRenderer.invoke('meetings:get', id),                     // { meta, transcript, analysis, qa } | null
    start: (opts) => ipcRenderer.invoke('meetings:start', opts),             // { title, prompt } → { ok, id } | { ok: false, error: 'busy' | 'mic-denied' | 'no-capture' }
    stop: () => ipcRenderer.invoke('meetings:stop'),
    screenOff: () => ipcRenderer.invoke('meetings:screenOff'),
    pause: () => ipcRenderer.invoke('meetings:pause'),
    resume: () => ipcRenderer.invoke('meetings:resume'),
    rename: (id, title) => ipcRenderer.invoke('meetings:rename', id, title),
    setSpeakers: (id, map) => ipcRenderer.invoke('meetings:setSpeakers', id, map),
    setSpeakerNames: (id, map) => ipcRenderer.invoke('meetings:setSpeakerNames', id, map),
    setExcludedSpeakers: (id, list) => ipcRenderer.invoke('meetings:setExcludedSpeakers', id, list),
    setSegmentSpeaker: (id, index, spk, start) => ipcRenderer.invoke('meetings:setSegmentSpeaker', id, index, spk, start),
    mergeSpeakers: (id, from, to) => ipcRenderer.invoke('meetings:mergeSpeakers', id, from, to),
    rediarize: (id, count) => ipcRenderer.invoke('meetings:rediarize', id, count),
    remove: (id) => ipcRenderer.invoke('meetings:remove', id),
    exportMd: (id) => ipcRenderer.invoke('meetings:exportMd', id),           // main shows the save dialog
    ask: (id, q) => ipcRenderer.invoke('meetings:ask', id, q),               // → { ok, a } | { ok: false, error }
    sendItem: (id, itemId, project) => ipcRenderer.invoke('meetings:sendItem', id, itemId, project),   // → { ok, taskId, status } | { ok: false, reason }
    reanalyze: (id) => ipcRenderer.invoke('meetings:reanalyze', id),
    retranscribe: (id, lang) => ipcRenderer.invoke('meetings:retranscribe', id, lang),
    reveal: (id) => ipcRenderer.invoke('meetings:reveal', id),               // Show in Finder
    audioUrl: (id, ch) => ipcRenderer.invoke('meetings:audioUrl', id, ch),   // ch 'mic' | 'system' | 'phone' → 'ao-meet://<id>/<ch>'
    watchLevels: (on) => ipcRenderer.invoke('meetings:watchLevels', Boolean(on)),   // gates the 10 Hz level events
    model: {
      status: () => ipcRenderer.invoke('meetings:model:status'),             // { models: { [id]: { present, size, downloading?, got? } }, vad: { present } }
      download: (id) => ipcRenderer.invoke('meetings:model:download', id),
      remove: (id) => ipcRenderer.invoke('meetings:model:remove', id),
    },
    settings: () => ipcRenderer.invoke('meetings:settings'),
    setSettings: (p) => ipcRenderer.invoke('meetings:setSettings', p),
    onChange: listen('meetings:changed'),                                    // a list row
    onLevel: listen('meetings:level'),                                       // { mic, system } dBFS, 10 Hz, only while watchLevels(true)
    onState: listen('meetings:state'),                                       // { recording, id, elapsedMs, paused, system, channels }
  },
  // contract v3.119 voice input: PCM16 16 kHz mono chunks go to main, stay in memory, are never written to disk
  voice: {
    settings: () => ipcRenderer.invoke('voice:settings'),          // { enabled, language: 'auto' | 'tr' | 'en', model, sendAfter, shortcut, status: { enabled, binary, models: { [id]: { present, size } } } }
    setSettings: (p) => ipcRenderer.invoke('voice:setSettings', p),
    start: () => ipcRenderer.invoke('voice:start'),                 // → { ok, id } | { ok: false, error: 'off' | 'mic-denied' }
    chunk: (id, pcm) => ipcRenderer.send('voice:chunk', id, pcm),   // ArrayBuffer of Int16 samples
    stop: (id, opts) => ipcRenderer.invoke('voice:stop', id, opts),             // → { ok, text } | { ok: false, error: 'no-binary' | 'checksum' | 'failed' | 'unknown' }
    cancel: (id) => ipcRenderer.send('voice:cancel', id),
    downloadModel: (id) => ipcRenderer.invoke('voice:downloadModel', id),   // → { ok } | { ok: false, error }
    onReply: listen('voice:reply'),                                 // v3.212 { chatId, say, text } at the end of a turn sent with { voice: true }; returns unsubscribe
    onProgress: listen('voice:progress'),                           // { phase: 'download', model, got, total } | 'downloaded' | 'starting' | 'transcribing' | 'idle'
  },
  push: {
    chooseKey: () => ipcRenderer.invoke('push:chooseKey'),   // { ok, error, keySet }: the main process reads and seals the .p8; its text never reaches the renderer
    removeKey: () => ipcRenderer.invoke('push:removeKey'),   // { ok, keySet }
  },
  auth: {   // Settings > Network > Authenticator (rows never carry a key)
    list: () => ipcRenderer.invoke('auth:list'),
    add: (text) => ipcRenderer.invoke('auth:add', text),
    qrFile: () => ipcRenderer.invoke('auth:qrFile'),
    qrClipboard: () => ipcRenderer.invoke('auth:qrClipboard'),
    remove: (id) => ipcRenderer.invoke('auth:remove', id),
    update: (id, patch) => ipcRenderer.invoke('auth:update', id, patch),
    code: (id) => ipcRenderer.invoke('auth:code', id),
    profiles: () => ipcRenderer.invoke('auth:profiles'),
  },
  vpn: {   // Settings > Network: the VPN profiles agents may connect without asking again
    consents: () => ipcRenderer.invoke('vpn:consents'),   // string[] of profile ids
    revoke: (id) => ipcRenderer.invoke('vpn:revoke', id),
    mfa: () => ipcRenderer.invoke('vpn:mfaGet'),   // { [profileId]: { mode: 'none'|'ask'|'auth', account? } }
    setMfa: (id, mode, account, append) => ipcRenderer.invoke('vpn:mfaSet', id, mode, account, append === true),
    onCodeRequest: listen('vpn:codeRequest'),   // { id, tab, profile, expiresAt } (never a code)
    onCodeDone: listen('vpn:codeDone'),         // { id }
    codeShown: (id) => ipcRenderer.invoke('vpn:codeShown', id),
    submitCode: (id, code, remember) => ipcRenderer.invoke('vpn:codeSubmit', id, code, remember === true),
    auth: () => ipcRenderer.invoke('vpn:authGet'),   // { modes: { [profileId]: 'password'|'password-otp'|'otp' }, saved: string[] } (no secret)
    setAuth: (id, mode) => ipcRenderer.invoke('vpn:authSet', id, mode),
    forgetPassword: (id) => ipcRenderer.invoke('vpn:forgetPassword', id),   // → boolean; the code goes to main only
    cancelCode: (id) => ipcRenderer.invoke('vpn:codeCancel', id),   // string[] left
  },
  away: {   // Away mode: black cover windows (not a macOS lock)
    state: () => ipcRenderer.invoke('away:state'),   // { on, pin: boolean, touchId: boolean }
    set: (on) => ipcRenderer.invoke('away:set', !!on),   // { ok, on?, reason?: 'no-unlock' | 'no-watchdog' }
    setPin: (pin) => ipcRenderer.invoke('away:setPin', pin),   // a PIN string (4-64 chars), or null/'' to remove it
    onState: listen('away:state'),   // { on }
  },
  icloud: {   // iCloud backup (src/cloud-backup.js)
    status: () => ipcRenderer.invoke('icloud:status'),             // { ok, auto, last }
    set: (patch) => ipcRenderer.invoke('icloud:set', patch),       // patch: { auto?: boolean }
    useLocal: () => ipcRenderer.invoke('icloud:useLocal'),         // sets the backup folder to the local default; { ok, folder, location }
    chooseFolder: () => ipcRenderer.invoke('icloud:chooseFolder'),   // native folder picker; saves the choice; { ok, folder, location } | { ok: false, code: 'cancelled' }
    gdrive: () => ipcRenderer.invoke('icloud:gdrive'),             // { ok, installed, options: [{ account, myDrive, folder }], downloadUrl?, provider: 'icloud'|'gdrive'|'folder', account }
    useGdrive: (folder) => ipcRenderer.invoke('icloud:useGdrive', folder),   // folder must be one of options[].folder; { ok, folder, location }
    openGdriveDownload: () => ipcRenderer.invoke('icloud:openGdriveDownload'),
    backup: () => ipcRenderer.invoke('icloud:backup'),             // { ok, at, projects, sessions } | { ok: false, code, error }
    list: () => ipcRenderer.invoke('icloud:list'),                 // { ok, backups: [{ machine, at, projects: [...] }] } | { ok: false, code: 'icloud-off', error }
    onProgress: (cb) => { ipcRenderer.on('icloud:progress', (_e, ev) => cb(ev)); },   // { phase: 'downloading' } | { phase: 'project', i, n, name }
    job: () => ipcRenderer.invoke('icloud:job'),                   // { ok, job } — job is null or { kind, startedAt, running, phase, items: [{ id, name, status, bytes, uploadedPct?, error? }], done, total, bytesTotal, bytesDone }
    onJob: (cb) => { ipcRenderer.on('icloud:job', (_e, job) => cb(job)); },   // pushed on every job update
    cancel: () => ipcRenderer.invoke('icloud:cancel'),             // stops waiting for iCloud downloads of the running restore
    onRestoreDone: (cb) => { ipcRenderer.on('icloud:restoreDone', (_e, r) => cb(r)); },   // { ok, results, summary } | { ok: false, code, error }
    restore: (machine, ids) => ipcRenderer.invoke('icloud:restore', machine, ids),   // asks for a base folder; { ok, results }
  },
  prefs: {
    get: () => ipcRenderer.invoke('prefs:get'),         // { resume: boolean, resumeWork: boolean, theme: 'auto' | name, look: 'pixel' | 'claude', mode: 'system' | 'light' | 'dark', manager: boolean, shareMcp: boolean, reloadMcp: boolean, fallback: boolean, sleepMinutes: 0 | 15 | 30 | 60, keepAwake: 'off' | 'working' | 'always', showAgyAccount: boolean | null, showCmdAccount: boolean | null, showOcAccount: boolean | null, office3d: boolean, teamMode: boolean } (theme: v3.1, manager: v3.2, sleepMinutes: v3.3, resumeWork: v3.7, shareMcp: v3.9, reloadMcp: v3.11, fallback: v3.17, showAgyAccount/showCmdAccount: v3.30, showOcAccount: v3.40, look/mode: v3.74, chatView: v3.80, office3d: v3.81, teamMode: v3.83, keepAwake: v3.78)
    set: (p) => ipcRenderer.invoke('prefs:set', p),
  },
  language: {
    get: () => ipcRenderer.invoke('language:get'),                 // { setting: 'auto'|code, lang: code, languages: [{ code, name }] } (locales/*.json)
    set: (setting) => ipcRenderer.invoke('language:set', setting),
    onChange: listen('language:changed'),                           // { setting, lang, languages }
  },
  tokens: {                                             // v3.13: token usage per project, from the transcripts
    report: (projectId) => ipcRenderer.invoke('tokens:report', projectId), // TokenReport | null
    brief: () => ipcRenderer.invoke('tokens:brief'),    // [{ id, usd, total, pct }] for today
    onBrief: listen('tokens:brief'),                    // the same, about once a minute
  },
  // v3.28: this user's other Agent Offices (src/link-host.js); every call returns the LinkView
  // v3.120 Studio experience: its sidebar's sessions (running and recent per project) and opening one
  studio: {
    sessions: () => ipcRenderer.invoke('studio:sessions'),                        // { experience, user: { name, email, account }, projects: StudioProject[] } | null
    setSessionPin: (entry, pin) => ipcRenderer.invoke('studio:setSessionPin', entry, pin),   // pin / unpin a session ({ sessionId, projectId, title }) → { ok }
    renameSession: (sessionId, name) => ipcRenderer.invoke('studio:renameSession', sessionId, name),   // v3.157 custom session name, '' clears it → { ok, name }
    stopTasks: (projectId, ptyId) => ipcRenderer.invoke('studio:stopTasks', projectId, ptyId),   // { ok, stopped }: ptyId omitted = every running task of the project
    runningCount: (projectId) => ipcRenderer.invoke('studio:runningCount', projectId),   // busy turns + running workers of the project
    workerRead: (projectId, sessionId, agentId, cursor) => ipcRenderer.invoke('studio:workerRead', projectId, sessionId, agentId, cursor),   // a finished worker's own transcript, read-only → readChat's result + { sid, agent } | { gone }
    open: (projectId, ref) => ipcRenderer.invoke('studio:open', projectId, ref),   // ref { n } | { sessionId } → { ok, projectId, n } | { ok: false, error }
  },
  link: {
    get: () => ipcRenderer.invoke('link:get'),
    invite: (o) => ipcRenderer.invoke('link:invite', o),            // v3.106 o: { reset: true } after the reset confirm
    join: (code, o) => ipcRenderer.invoke('link:join', code, o),    // { ok, error?, view, resetDone?, recovered? }
    reset: (o) => ipcRenderer.invoke('link:reset', o),              // v3.106 o: { retryOnly? } → { ok, recovered?, reason?, code?, folder?, view }
    invitePhone: () => ipcRenderer.invoke('link:invitePhone'),      // ios-ctl: a phone's pairing code (view.pairing.kind 'controller', shown as a QR)
    cancel: () => ipcRenderer.invoke('link:cancel'),
    setName: (name) => ipcRenderer.invoke('link:setName', name),
    rename: (id, name) => ipcRenderer.invoke('link:rename', id, name),
    setPaused: (id, on) => ipcRenderer.invoke('link:setPaused', id, on),   // v3.101 the one control per device: nothing is accepted from a paused one
    remove: (id) => ipcRenderer.invoke('link:remove', id),
    setAllowHandoff: (id, on) => ipcRenderer.invoke('link:setAllowHandoff', id, on),   // v3.29
    setPush: (id, on) => ipcRenderer.invoke('link:setPush', id, on),   // phone push: per-phone toggle
    setShareClipboard: (id, on) => ipcRenderer.invoke('link:setShareClipboard', id, on),   // v3.212 host clipboard switch (default ON)
    setAllowRemoteDesktop: (id, on) => ipcRenderer.invoke('link:setAllowRemoteDesktop', id, on),   // v3.212 sealed, default OFF
    setRdOnPair: (on) => ipcRenderer.invoke('link:setRdOnPair', on),
    rdConnect: (id, opts) => ipcRenderer.invoke('rd:connect', id, opts),   // → { ok, reason? }
    setAllowAccounts: (id, on) => ipcRenderer.invoke('link:setAllowAccounts', id, on), // v3.31: later account sign-in
    sessOpen: (id, project, sid) => ipcRenderer.invoke('link:sessOpen', id, project, sid),       // v3.100 → { ok, id?, reason? }
    sessKeep: (sessId) => ipcRenderer.invoke('link:sessKeep', sessId),
    sessClose: (sessId) => ipcRenderer.invoke('link:sessClose', sessId),
    onSess: listen('link:sess'),   // { id, pub, project, seq, items, reset } | { id, pub, project, reason, end: true }
    handoffAnswer: (id, accept, mcpNames) => ipcRenderer.invoke('link:handoffAnswer', id, accept, mcpNames),
    onMcpPick: listen('link:mcpPick'),   // { id, message, detail, title, go, cancel, servers: [{ name, checked }] }
    mcpPicked: (id, names) => ipcRenderer.invoke('link:mcpPicked', id, names),
    handoffUnqueue: (projectId) => ipcRenderer.invoke('link:handoffUnqueue', projectId),
    handoffAsk: (dir) => ipcRenderer.invoke('link:handoffAsk', dir),     // outcome unknown: ask the receiver again
    handoffKeep: (dir) => ipcRenderer.invoke('link:handoffKeep', dir),   // outcome unknown: keep it here (confirm dialog)
    send: (id, project, text) => ipcRenderer.invoke('link:send', id, project, text),
    handOff: (projectId, deviceId) => ipcRenderer.invoke('link:handOff', projectId, deviceId),   // v3.32 Machines panel Move ▸
    projOp: (deviceId, projectId, op) => ipcRenderer.invoke('link:projOp', deviceId, projectId, op),   // v3.33 start/wake/sleep/stop there
    // v3.34 remote Claude login relay: no URL or code ever comes back here (the page opens from main)
    loginStart: (id, account) => ipcRenderer.invoke('link:loginStart', id, account),   // { ok, id?, reason? }
    loginOpen: (loginId) => ipcRenderer.invoke('link:loginOpen', loginId),
    loginCode: (loginId, code) => ipcRenderer.invoke('link:loginCode', loginId, code), // { ok, reason? }
    loginCancel: (loginId) => ipcRenderer.invoke('link:loginCancel', loginId),
    onChange: listen('link:changed'),
  },
  // project handoff progress (src/sync-jobs.js): the running and recent jobs, cancel, a throttled push, and focus on a repeated click
  sync: {
    jobs: () => ipcRenderer.invoke('sync:jobs'),
    cancel: (id) => ipcRenderer.invoke('sync:cancel', id),
    onChange: listen('sync:changed'),
    onFocus: listen('sync:focus'),
  },
  // v3.46 HQ: board, settings, report text (data), remote rows' manage actions
  autodev: {
    waiting: () => ipcRenderer.invoke('autodev:waiting'),
    approve: (id) => ipcRenderer.invoke('autodev:approve', id),
    dismiss: (id) => ipcRenderer.invoke('autodev:dismiss', id),
  },
  hq: {
    get: () => ipcRenderer.invoke('hq:get'),
    setSettings: (patch) => ipcRenderer.invoke('hq:setSettings', patch),
    open: () => ipcRenderer.invoke('hq:open'),
    markRead: (id) => ipcRenderer.invoke('hq:markRead', id),
    openFolder: () => ipcRenderer.invoke('hq:openFolder'),
    report: (id) => ipcRenderer.invoke('hq:report', id),
    remoteOp: (key, op) => ipcRenderer.invoke('hq:remoteOp', key, op),
    cancel: (id) => ipcRenderer.invoke('hq:cancel', id),
    resume: (id) => ipcRenderer.invoke('hq:resume', id),   // v3.92 Continue on a blocked stage
    retry: (id) => ipcRenderer.invoke('hq:retry', id),   // v0.22.57 send a lost/failed/expired task again
    answer: (id, text) => ipcRenderer.invoke('hq:answer', id, text),   // reply to a card that waits for an answer
    dismiss: (id) => ipcRenderer.invoke('hq:dismiss', id),   // v0.22.57 mark it handled
    onBoard: listen('hq:board'),
  },
  // v3.134 order templates: list, save, remove; fromOrder gives an order card's text, type and targets (fills nothing)
  templates: {
    list: () => ipcRenderer.invoke('templates:list'),
    save: (tpl) => ipcRenderer.invoke('templates:save', tpl),
    remove: (id) => ipcRenderer.invoke('templates:remove', id),
    fromOrder: (cardId) => ipcRenderer.invoke('templates:fromOrder', cardId),
    onChange: listen('templates:changed'),
  },
  // v3.131 the board: order and chat cards, types, Done, reports
  board: {
    cards: () => ipcRenderer.invoke('board:cards'),
    setType: (id, type) => ipcRenderer.invoke('board:setType', id, type),
    done: (id) => ipcRenderer.invoke('board:done', id),
    report: (range, groupBy) => ipcRenderer.invoke('board:report', range, groupBy),
    onCards: listen('board:cards'),
  },
  // v3.47 Routines: definitions only from this UI (no MCP tool, no peer); held approvals answered here
  routines: {
    get: () => ipcRenderer.invoke('routines:get'),
    save: (r) => ipcRenderer.invoke('routines:save', r),
    remove: (id) => ipcRenderer.invoke('routines:delete', id),
    setPaused: (id, paused) => ipcRenderer.invoke('routines:setPaused', id, paused),
    runNow: (id) => ipcRenderer.invoke('routines:runNow', id),
    approve: (heldId, allow) => ipcRenderer.invoke('routines:approve', heldId, allow),
    markRead: (runId) => ipcRenderer.invoke('routines:markRead', runId),
    setCfg: (cfg) => ipcRenderer.invoke('routines:setCfg', cfg),
    preview: (schedule) => ipcRenderer.invoke('routines:preview', schedule),
    summary: (request) => ipcRenderer.invoke('routines:summary', request),
    onChange: listen('routines:changed'),
  },
  office: {
    onData: listen('office:data'),
    themes: () => ipcRenderer.invoke('office:themes'),   // gallery + user themes.json (contract v3.1)
    today: () => ipcRenderer.invoke('office:today'),     // today's deliveries (contract v2.9)
  },
});
