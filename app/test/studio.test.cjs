'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../src/studio.js');

test('experience: office unless it is studio', () => {
  assert.equal(S.normalizeExperience('studio'), 'studio');
  for (const v of [undefined, null, '', 'Studio', 'office', 1, {}]) assert.equal(S.normalizeExperience(v), 'office');
});

test('experience is persisted in state.json and read back (main.js wiring)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /experience: STU\.normalizeExperience\(state\.experience\)/, 'prefs() reports it');
  assert.match(src, /raw\.experience === 'studio' \? \{ experience: 'studio' \} : \{\}/, 'loaded only when studio');
  assert.match(src, /const vx = STU\.prefsPatch\(prefs\(\), p\);/, 'prefs:set goes through prefsPatch');
  assert.match(src, /if \(vx\.clearSince\) studioSince\.clear\(\);/, 'an experience change restarts the 24 h clocks');
  assert.match(src, /if \(vx\.switchIdle\) guiSwitchIdle\(\);/, 'entering Studio moves idle tabs');
});

test('recent list: valid, unique, newest first, capped', () => {
  const ids = ['a', 'b'];
  const raw = [
    { projectId: 'a', sessionId: 's1', title: 'one', dir: '/x', at: 10 },
    { projectId: 'a', sessionId: 's1', title: 'dup', dir: '/x', at: 99 },
    { projectId: 'gone', sessionId: 's2', at: 20 },
    { projectId: 'b', sessionId: 'bad id!', at: 20 },
    { projectId: 'b', sessionId: 's3', at: 30 },
    { projectId: 'b', sessionId: 's4', at: Number.NaN },
    null, 'x',
  ];
  const out = S.normalizeRecent(raw, ids);
  assert.deepEqual(out.map((r) => r.sessionId), ['s3', 's1']);
  assert.equal(out[1].title, 'one', 'the first entry of a session wins');
  assert.deepEqual(S.normalizeRecent('nope', ids), []);
  const many = Array.from({ length: 80 }, (_, i) => ({ projectId: 'a', sessionId: `s${i}`, at: i }));
  assert.equal(S.normalizeRecent(many, ids).length, S.RECENT_MAX);
  const added = S.addRecent(out, { projectId: 'a', sessionId: 's1', title: 'new', dir: '/x', at: 100 }, ids);
  assert.deepEqual(added.map((r) => [r.sessionId, r.title]), [['s1', 'new'], ['s3', '']]);
  assert.deepEqual(S.dropRecent(added, 'a', 's1').map((r) => r.sessionId), ['s3']);
});

test('24 h rule: tracked from the first time asleep, closes only closable sessions past 24 h', () => {
  const since = new Map();
  const H = 60 * 60 * 1000;
  S.trackAsleep(since, ['p:1', 'p:2', 'p'], 0);
  S.trackAsleep(since, ['p:1', 'p:2', 'p'], 10 * H);
  assert.equal(since.get('p:1'), 0, 'the first time counts');
  S.trackAsleep(since, ['p:1', 'p'], 20 * H);
  assert.equal(since.has('p:2'), false, 'woke up: dropped');
  S.trackAsleep(since, ['p:1', 'p', 'p:2'], 21 * H);
  const closable = (id) => id.includes(':');
  assert.deepEqual(S.dueToClose(since, 24 * H, closable), [], 'exactly 24 h is not more than 24 h');
  assert.deepEqual(S.dueToClose(since, 24 * H + 1, closable), ['p:1'], 'the main tab never closes; p:2 restarted its clock');
  assert.deepEqual(S.dueToClose(since, 46 * H, closable).sort(), ['p:1', 'p:2']);
});

test('session listing: main tab first, tabs by number, no shells, recent newest first per project', () => {
  const projects = [
    { id: 'a', name: 'Alpha', dir: '/w/alpha', tabs: [{ n: 3, dir: '/w/alpha' }, { n: 2, worktree: { branch: 'agent-office/2' } }, { n: 4, shell: true, dir: '/w' }, { n: 5, staffId: 'm1' }] },
    { id: 'b', name: 'Beta', dir: '/w/beta', engine: 'agy' },
  ];
  const status = [{ id: 'a', isRunning: true, isAsleep: false, attention: 'permission', tabs: [{ n: 2, isRunning: false, isAsleep: true }, { n: 3, isRunning: true, isAsleep: false }] }];
  const recent = [{ projectId: 'a', sessionId: 'old', title: '', dir: '/w/alpha', at: 1 }, { projectId: 'a', sessionId: 'new', title: 'Fix', dir: '', at: 5 }];
  const out = S.listSessions({ projects, status, recent, activeId: 'a', staff: [{ id: 'm1', name: 'Ada' }] });
  assert.deepEqual(out[0].running.map((r) => [r.ptyId, r.label, r.isRunning, r.isAsleep]), [
    ['a', 'Alpha', true, false], ['a:2', 'agent-office/2', false, true], ['a:3', 'alpha', true, false], ['a:5', 'Ada', false, false]]);
  assert.deepEqual(out[0].running.map((r) => r.title), ['', '', '', ''], 'no transcript info: no name (the renderer shows New session)');
  // v3.120 Studio UX: a running session is named from its transcript (/rename or Claude's title, else the first prompt)
  const infos = { a: { title: 'Renamed', prompt: 'p', branch: 'main', at: 7, busy: true }, 'a:3': { title: '', prompt: 'Fix the build', waiting: true }, 'a:2': { title: 'asleep' } };
  const named = S.listSessions({ projects, status, recent, infoOf: (id) => infos[id] || null })[0].running;
  assert.deepEqual(named.map((r) => [r.title, r.branch, r.at, r.busy, r.waiting]), [
    ['Renamed', 'main', 7, true, false], ['', '', 0, false, false], ['Fix the build', '', 0, false, true], ['', '', 0, false, false]]);
  assert.deepEqual(out[0].recent.map((r) => [r.sessionId, r.title]), [['new', 'Fix'], ['old', 'alpha']]);
  assert.equal(out[0].active, true);
  assert.equal(out[0].attention, 'permission');
  assert.deepEqual(out[1].running.map((r) => r.ptyId), ['b'], 'a project without status still lists its main tab');
  assert.equal(out[1].engine, 'agy');
  const many = Array.from({ length: S.RECENT_LISTED + 20 }, (_, i) => ({ projectId: 'b', sessionId: `s${i}`, at: i }));
  assert.equal(S.listSessions({ projects, status, recent: many })[1].recent.length, S.RECENT_LISTED, 'the sidebar pages them with "Show more"');
});

test('account display name from .claude.json', () => {
  assert.equal(S.accountDisplayName({ oauthAccount: { displayName: '  Ada  ' } }), 'Ada');
  for (const v of [null, {}, { oauthAccount: {} }, { oauthAccount: { displayName: 3 } }]) assert.equal(S.accountDisplayName(v), '');
});

test('hotkeys: the toggle everywhere, Studio keys only in Studio', async () => {
  const { studioKey, otherExperience } = await import('../src/studio-keys.mjs');
  const mac = { mac: true };
  const lin = { mac: false };
  assert.deepEqual(studioKey({ ...mac, meta: true, shift: true, code: 'KeyE' }, 'office'), { type: 'toggle' });
  assert.deepEqual(studioKey({ ...lin, ctrl: true, shift: true, code: 'KeyE' }, 'studio'), { type: 'toggle' });
  assert.equal(studioKey({ ...mac, meta: true, code: 'KeyE' }, 'office'), null, '⌘E alone is not the toggle');
  assert.equal(studioKey({ ...mac, meta: true, code: 'Digit1' }, 'office'), null, 'the Office keeps ⌘1');
  assert.equal(studioKey({ ...mac, meta: true, code: 'KeyN' }, 'office'), null);
  assert.deepEqual(studioKey({ ...mac, meta: true, code: 'Digit1' }, 'studio'), { type: 'session', index: 0 });
  assert.deepEqual(studioKey({ ...mac, meta: true, code: 'Digit9' }, 'studio'), { type: 'session', index: 8 });
  assert.equal(studioKey({ ...mac, meta: true, code: 'Digit0' }, 'studio'), null, '⌘0 stays HQ');
  assert.deepEqual(studioKey({ ...mac, meta: true, code: 'KeyN' }, 'studio'), { type: 'new' });
  assert.deepEqual(studioKey({ ...mac, meta: true, shift: true, code: 'KeyN' }, 'studio'), { type: 'newWorktree' });
  assert.deepEqual(studioKey({ ...lin, ctrl: true, shift: true, alt: true, code: 'KeyN' }, 'studio'), { type: 'newWorktree' });
  assert.deepEqual(studioKey({ ...lin, ctrl: true, shift: true, code: 'KeyN' }, 'studio'), { type: 'new' });
  assert.deepEqual(studioKey({ ...mac, meta: true, code: 'KeyL' }, 'studio'), { type: 'focus' });
  assert.equal(studioKey({ ...mac, meta: true, shift: true, code: 'KeyN' }, 'office'), null);
  assert.equal(studioKey({ ...mac, meta: true, code: 'KeyL' }, 'office'), null);
  assert.deepEqual(studioKey({ ...mac, meta: true, code: 'KeyK' }, 'studio'), { type: 'search' });
  assert.equal(studioKey({ ...mac, meta: true, alt: true, code: 'KeyK' }, 'studio'), null);
  assert.deepEqual(studioKey({ ...lin, ctrl: true, shift: true, code: 'Digit2' }, 'studio'), { type: 'session', index: 1 });
  assert.equal(studioKey({ ...lin, ctrl: true, code: 'Digit2' }, 'studio'), null, 'Ctrl+2 goes to the terminal on Linux');
  assert.equal(otherExperience('office'), 'studio');
  assert.equal(otherExperience('studio'), 'office');
});

test('guiEligible: Studio shows Claude Code tabs as a chat, on every platform', () => {
  const GS = require('../src/gui-session.js');
  const base = { chatView: false, terminal: false, engine: 'claude', hq: false, shell: false, platform: 'darwin' };
  assert.equal(GS.guiEligible(base), false, 'Office without the chat view');
  assert.equal(GS.guiEligible({ ...base, studio: true }), true);
  assert.equal(GS.guiEligible({ ...base, studio: true, platform: 'win32' }), true, 'Windows: the GUI chat too (v3.161)');
  assert.equal(GS.guiEligible({ ...base, studio: true, terminal: true }), false, 'a tab switched to its terminal stays there');
  assert.equal(GS.guiEligible({ ...base, studio: true, hq: true }), false, 'HQ keeps its terminal');
});

test('studio IPC validates the sender and its arguments (main.js wiring)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /ipcMain\.handle\('studio:sessions', \(e\) => \{\n {2}if \(!fromWin\(e\)\) return null;/);
  assert.match(src, /ipcMain\.handle\('studio:open', \(e, projectId, ref\) => \{\n {2}if \(!fromWin\(e\) \|\| typeof projectId !== 'string'/);
  assert.match(src, /studioRecent\(\)\.some\(\(r\) => r\.projectId === p\.id && r\.sessionId === sid\)/, 'only a listed recent session resumes');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(pre, /ipcRenderer\.invoke\('studio:sessions'\)/);
  assert.match(pre, /ipcRenderer\.invoke\('studio:open', projectId, ref\)/);
});

test('closable: only a plain extra Claude Code tab in the project folder, unlocked, with no open task', () => {
  const project = { id: 'p', name: 'P', dir: '/w/p' };
  const ok = { sid: 'abc-1', handoffLocked: false, guiTaskOpen: false };
  const tab = { n: 2 };
  assert.equal(S.closable({ project, tab }, ok), true, 'a plain extra Claude tab');
  assert.equal(S.closable({ project, tab: { n: 2, dir: '/w/p/' } }, ok), true, 'its dir is the project dir');
  assert.equal(S.closable({ project }, ok), false, 'the main tab');
  assert.equal(S.closable(null, ok), false);
  assert.equal(S.closable({ project: { ...project, hq: true }, tab }, ok), false, 'HQ');
  assert.equal(S.closable({ project: { ...project, engine: 'agy' }, tab }, ok), false, 'another engine');
  assert.equal(S.closable({ project, tab: { n: 2, staffId: 'm1' } }, ok), false, 'a desk');
  assert.equal(S.closable({ project, tab: { n: 2, worktree: { branch: 'b' } } }, ok), false, 'a worktree');
  assert.equal(S.closable({ project, tab: { n: 2, shell: true } }, ok), false, 'a shell');
  assert.equal(S.closable({ project, tab }, { ...ok, handoffLocked: true }), false, 'handoff locked');
  assert.equal(S.closable({ project, tab }, { ...ok, guiTaskOpen: true }), false, 'a task is open');
  assert.equal(S.closable({ project, tab: { n: 2, dir: '/w/other' } }, ok), false, 'its own dir (Recent resumes in the project folder)');
  assert.equal(S.closable({ project, tab }, { ...ok, sid: '' }), false, 'no session to resume');
});

test('sweepStep: only time asleep in Studio counts', () => {
  const H = 60 * 60 * 1000;
  const since = new Map();
  assert.deepEqual(S.sweepStep(since, ['p:2'], 0, 'office'), []);
  assert.equal(since.size, 0, 'nothing tracked in the Office');
  S.sweepStep(since, ['p:2'], 1 * H, 'studio');
  since.set('p:3', 0);
  assert.deepEqual(S.sweepStep(since, ['p:2', 'p:3'], 30 * H, 'office'), [], 'nothing closes in the Office');
  assert.equal(since.size, 0, 'the Office clears the clocks');
  assert.deepEqual(S.sweepStep(since, ['p:2', 'p:3'], 40 * H, 'studio'), [], 'back in Studio: the clock starts again');
  assert.equal(since.get('p:2'), 40 * H);
  assert.deepEqual(S.sweepStep(since, ['p:2', 'p:3'], 64 * H + 1, 'studio', (id) => id === 'p:2'), ['p:2']);
});

test('prefsPatch and idleMoveTarget: entering Studio moves idle tabs once, leaving moves nothing back', () => {
  const none = { patch: {}, switchIdle: false, clearSince: false, leftStudio: false };
  assert.deepEqual(S.prefsPatch({ chatView: false, experience: 'office' }, { experience: 'studio' }),
    { patch: { experience: 'studio' }, switchIdle: true, clearSince: true, leftStudio: false }, 'entering: idle tabs move');
  assert.deepEqual(S.prefsPatch({ chatView: false, experience: 'studio' }, { experience: 'office' }),
    { patch: { experience: 'office' }, switchIdle: false, clearSince: true, leftStudio: true }, 'leaving: nothing moves');
  assert.deepEqual(S.prefsPatch({ experience: 'studio' }, { experience: 'studio' }), none);
  assert.deepEqual(S.prefsPatch({ experience: 'office' }, { experience: 'nope' }), none);
  assert.deepEqual(S.prefsPatch({ chatView: false }, { chatView: true }), { ...none, patch: { chatView: true }, switchIdle: true });
  assert.deepEqual(S.prefsPatch({}, null), none);
  const m = (o) => S.idleMoveTarget({ gui: false, studio: false, studioStarted: false, chatTarget: false, studioTarget: true, ...o });
  // in Studio: an idle terminal tab moves to the chat (once: then it is one), unless Studio would start it in a terminal
  assert.equal(m({ studio: true }), true, 'entering Studio: an Office terminal tab moves');
  assert.equal(m({ studio: true, gui: true }), null, 'already a chat: no second move');
  assert.equal(m({ studio: true, studioTarget: false }), null, 'switched to its terminal by the person, HQ, Windows');
  assert.equal(m({ studio: true, gui: true, chatTarget: false }), null, 'the chat view going off in Studio moves nothing');
  // in the Office: a tab that ran as a chat in Studio keeps it; others follow the chat view (v3.108, unchanged)
  assert.equal(m({ gui: true, studioStarted: true }), null, 'leaving Studio: no move back');
  assert.equal(m({ gui: true, studioStarted: true, chatTarget: true }), null);
  assert.equal(m({}), null, 'an Office terminal stays one');
  assert.equal(m({ chatTarget: true }), true, 'the chat view turned on');
  assert.equal(m({ gui: true, chatTarget: false }), false, 'the chat view turned off (a tab not from Studio)');
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /STU\.idleMoveTarget\(\{ gui: Boolean\(t\.gui\), studio, studioStarted: studioStarted\.has\(pid\), chatTarget: guiTab\(pid, r, \{ studio: false \}\), studioTarget: guiTab\(pid, r, \{ studio: true \}\) \}\) === null \|\| handoffLocked\(pid\) \|\| guiHolds\(pid\)\) continue;\n {6}const sid = idleSession\(pid\);\n {6}if \(!sid \|\| \(t\.gui && \(t\.asks\(\)\.length > 0 \|\| t\.live\(\)\.busy\)\)\) continue;/, 'busy tabs are never restarted');
  assert.match(src, /if \(vx\.leftStudio\) for \(const \[pid, t\] of terms\) if \(t\.gui\) studioStarted\.add\(pid\);/);
  assert.match(src, /guiSwitchIdle\(\); {3}\/\/ v3\.108 a tab left in the other mode/, 'the tick moves busy tabs once idle');
});

test('chat view: a GUI tab always shows its chat; Studio offers the Chat button over a terminal tab', async () => {
  const { chatShownFor, chatButtonFor } = await import('../src/chat-view.mjs');
  const f = { chatView: false, studio: false, win: false, isGui: false, chatOff: false };
  assert.equal(chatShownFor(f), false, 'Office, chat view off, a terminal tab');
  assert.equal(chatShownFor({ ...f, isGui: true }), true, 'a GUI tab started in Studio, now in the Office: its chat, not an empty terminal');
  assert.equal(chatShownFor({ ...f, isGui: true, chatView: true }), true, 'chat view on');
  assert.equal(chatShownFor({ ...f, studio: true }), true, 'Studio: always the chat view (v3.161)');
  assert.equal(chatShownFor({ ...f, studio: true, chatOff: true }), true, 'switched from its chat: chat mode (the button brings it back)');
  assert.equal(chatShownFor({ ...f, studio: true, win: true }), true, 'Windows: the chat too (v3.161)');
  assert.equal(chatShownFor({ ...f, studio: true, hq: true }), true, 'HQ in Studio: its chat');
  assert.equal(chatShownFor({ ...f, hq: true }), false, 'HQ in the Office without the chat view');
  const b = { ...f, capable: true, hq: false };
  assert.equal(chatButtonFor(b), false, 'Office, chat view off');
  assert.equal(chatButtonFor({ ...b, chatView: true, chatOff: true }), true);
  assert.equal(chatButtonFor({ ...b, studio: true }), true, 'Studio: a terminal tab can move on a click');
  assert.equal(chatButtonFor({ ...b, studio: true, isGui: true }), false, 'already a GUI chat');
  assert.equal(chatButtonFor({ ...b, studio: true, hq: true }), false, 'HQ switches the view only');
  assert.equal(chatButtonFor({ ...b, studio: true, win: true }), true, 'Windows: same as elsewhere (v3.161)');
  assert.equal(chatButtonFor({ ...b, studio: true, capable: false }), false, 'a shell or another engine');
});

test('status isGui: a stopped tab reports the mode it would start in (main.js wiring)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /function guiMode\(id\) \{\n {2}const t = terms\.get\(id\);\n {2}if \(t\) return Boolean\(t\.gui\);/);
  assert.match(src, /isGui: guiMode\(P\.tabPtyId\(p\.id, t\.n\)\)/);
});

test('v3.120 Auto turns the project\'s Auto-approve on; no other mode does (and none turns it off)', () => {
  assert.equal(S.turnsAutoApproveOn('auto'), true);
  for (const m of ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', '']) assert.equal(S.turnsAutoApproveOn(m), false, m);
});

test('v3.120 the title bar Studio switch: role=switch, no-drag, same toggle, hotkey tooltip', async () => {
  const { experienceSwitch } = await import('../src/studio-keys.mjs');
  assert.deepEqual(experienceSwitch('studio', true), { checked: true, ariaChecked: 'true', hotkey: '⌘⇧E' });
  assert.deepEqual(experienceSwitch('office', false), { checked: false, ariaChecked: 'false', hotkey: 'Ctrl+Shift+E' });
  assert.equal(experienceSwitch('bogus', true).checked, false);
  const html = fs.readFileSync(path.join(__dirname, '../renderer/index.html'), 'utf8');
  const btn = /<button id="experience-switch"[^>]*>/.exec(html)?.[0] || '';
  assert.match(btn, /role="switch"/);
  assert.match(btn, /aria-checked=/);
  assert.ok(html.indexOf('id="experience-switch"') > html.indexOf('id="stats"'), 'the switch sits after the stats');
  const css = fs.readFileSync(path.join(__dirname, '../renderer/style.css'), 'utf8');
  assert.match(css, /#experience-switch \{[^}]*-webkit-app-region: no-drag/);
  assert.match(css, /@media \(max-width: \d+px\) \{ #experience-switch \.xs-label \{ display: none; \} \}/);
  const app = fs.readFileSync(path.join(__dirname, '../renderer/app.js'), 'utf8');
  assert.match(app, /\$\('experience-switch'\)\?\.addEventListener\('click', \(\) => setExperience\(otherExperience\(experience\)\)\)/,
    'the switch uses the same experience switch as ⌘⇧E');
  for (const lang of ['en', 'tr']) {
    const s = JSON.parse(fs.readFileSync(path.join(__dirname, `../locales/${lang}.json`), 'utf8')).studio;
    assert.ok(s.switchLabel && s.switchTitle.includes('{key}'), lang);
  }
});

test('v3.120 a GUI chat of an Auto-approve project starts in auto mode, never a desk, guarded, skip or HQ session', () => {
  const modes = ['auto', 'default', 'acceptEdits', 'plan'];
  const auto = ['--permission-mode', 'auto'];
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, modes }), auto);
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: false, modes }), auto, 'v3.149 Auto-approve off: auto mode too');
  assert.deepEqual(S.guiStartModeArgs({ gui: true, modes }), auto, 'v3.149 auto mode by default');
  assert.deepEqual(S.guiStartModeArgs({ gui: false, autoApprove: true, modes }), [], 'the terminal path is unchanged');
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, hq: true, modes }), [], 'never HQ');
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, lock: S.modeLock({ desk: true }), modes }), [], 'a desk or guarded session keeps its rules');
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, lock: S.modeLock({ skip: true }), modes }), [], 'skip permissions stays bypass');
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, modes: ['default', 'plan'] }), [], 'the account has no auto mode');
  assert.deepEqual(S.guiStartModeArgs(), []);
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /const startMode = STU\.guiStartModeArgs\(\{ gui: true, autoApprove: P\.autoApproveOf\(project\), hq: Boolean\(project\.hq\)/);
  assert.match(main, /GS\.guiArgs\(guiPrompt \? args\.slice\(0, -1\) : args\), \.\.\.\(kept\.mode\.length \? kept\.mode : startMode\), \.\.\.kept\.model\]/, 'only the GUI spawn gets it');
});

test('modelListPending: a model waits (not-running) until the initialize answer; modes and old wrappers do not', () => {
  assert.equal(S.modelListPending('model', false), true);
  assert.equal(S.modelListPending('model', true), false);
  assert.equal(S.modelListPending('model', undefined), false);
  assert.equal(S.modelListPending('mode', false), false);
});

test('guiStartModeArgs: no reported modes (never probed) means no mode flag', () => {
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, modes: [] }), []);
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, modes: ['default', 'plan'] }), []);
  assert.deepEqual(S.guiStartModeArgs({ gui: true, autoApprove: true, modes: ['default', 'auto'] }), ['--permission-mode', 'auto']);
});

test('autoApproveAfterSet: a late set-Auto ok never turns Auto-approve back on after the person changed it', () => {
  assert.equal(S.autoApproveAfterSet({ before: false, after: false, epochBefore: 3, epochAfter: 3 }), true, 'the normal case');
  assert.equal(S.autoApproveAfterSet({ before: true, after: false, epochBefore: 3, epochAfter: 4 }), false, 'turned off meanwhile');
  assert.equal(S.autoApproveAfterSet({ before: false, after: false, epochBefore: 3, epochAfter: 5 }), false, 'on then off meanwhile');
  assert.equal(S.autoApproveAfterSet({ before: false, after: true, epochBefore: 3, epochAfter: 4 }), false, 'already on');
});

test('v3.151 guiAutoUpgrade: a chat started without a mode switches to auto once the account offers it', () => {
  const modes = ['default', 'acceptEdits', 'auto'];
  assert.equal(S.guiAutoUpgrade({ gui: true, modes }), true, 'untouched chat, auto offered');
  assert.equal(S.guiAutoUpgrade({ gui: true, modes: ['default', 'plan'] }), false, 'auto not offered');
  assert.equal(S.guiAutoUpgrade({ gui: true, modes: [] }), false, 'still unprobed');
  assert.equal(S.guiAutoUpgrade({ gui: true, modes, currentMode: 'plan' }), false, 'the person picked a mode');
  assert.equal(S.guiAutoUpgrade({ gui: true, modes, currentMode: 'auto' }), false, 'already auto');
  assert.equal(S.guiAutoUpgrade({ gui: true, modes, currentMode: 'default' }), false, 'the person picked Ask permissions');
  assert.equal(S.guiAutoUpgrade({ gui: true, hq: true, modes }), false, 'never HQ');
  assert.equal(S.guiAutoUpgrade({ gui: true, lock: 'desk', modes }), false, 'never a desk or guarded session');
  assert.equal(S.guiAutoUpgrade({ gui: true, lock: 'bypass', modes }), false, 'never skip-permissions');
  assert.equal(S.guiAutoUpgrade({ gui: false, modes }), false, 'never a terminal');
  assert.equal(S.guiAutoUpgrade(), false);
});

test('v3.162 managerAnswers: a picked non-auto mode gets the permission cards even with Auto-approve on', () => {
  assert.equal(S.managerAnswers({ autoApprove: true, mode: 'auto' }), true);
  assert.equal(S.managerAnswers({ autoApprove: true, mode: '' }), true, 'no mode set yet');
  for (const mode of ['default', 'acceptEdits', 'plan']) assert.equal(S.managerAnswers({ autoApprove: true, mode }), false, mode);
  assert.equal(S.managerAnswers({ autoApprove: false, mode: 'auto' }), false);
});

test('v3.162 restartPickArgs: a restarted chat gets the picked mode and model back', () => {
  const modes = ['auto', 'default', 'plan'];
  const models = ['', 'opus', 'sonnet'];
  assert.deepEqual(S.restartPickArgs({ picks: { mode: 'default', model: 'opus' }, modes, models }), { mode: ['--permission-mode', 'default'], model: ['--model', 'opus'] });
  assert.deepEqual(S.restartPickArgs({ picks: { mode: 'plan' }, modes, lock: 'bypass', models }), { mode: [], model: [] }, 'a locked session keeps its mode');
  assert.deepEqual(S.restartPickArgs({ picks: { mode: 'bypassPermissions', model: 'gone' }, modes, models }), { mode: [], model: [] });
  assert.deepEqual(S.restartPickArgs({ picks: null, modes, models }), { mode: [], model: [] });
});

test('v3.162 main wires the picks: guiAsk consults the session mode, chat:setting records, the start re-applies', () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /autoApprove = STU\.managerAnswers\(\{ autoApprove, mode: terms\.get\(id\)\?\.settings\?\.\(\)\.mode/);
  assert.match(main, /if \(r === 'ok'\) guiPicks\.set\(/);
  assert.match(main, /STU\.restartPickArgs\(\{ picks: guiPicks\.get\(id\)/);
});

test('closed sessions: kept apart from recent, survive normalize, and do not crowd out recent', () => {
  const ids = ['a'];
  const list = S.addRecent(S.addRecent([], { projectId: 'a', sessionId: '11111111-1111-4111-8111-111111111111', title: 'old', dir: '/x', at: 1 }, ids),
    { projectId: 'a', sessionId: '22222222-2222-4222-8222-222222222222', title: 'shut', dir: '/x', at: 2, closed: true }, ids);
  assert.equal(list.find((r) => r.title === 'shut').closed, true);
  assert.equal(list.find((r) => r.title === 'old').closed, undefined);
  const view = S.listSessions({ projects: [{ id: 'a', name: 'A', dir: '/x' }], status: [], recent: list });
  assert.deepEqual(view[0].recent.map((r) => r.title), ['old']);
  assert.deepEqual(view[0].closed.map((r) => r.title), ['shut']);
  const merged = S.mergeRecent(list, [], { limit: 1 });
  assert.equal(merged.length, 2);   // one recent (limit 1) plus the closed one
});

test('closing a sleeping tab never wakes it: the close path has no start or wake call', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const body = src.slice(src.indexOf("ipcMain.handle('tabs:close'"), src.indexOf('// --- moving a session to another computer'));
  assert.ok(!/startPty\(id, \{ resume: true \}\)/.test(body.split('if (g.ok)')[0]));
  assert.match(body, /rememberClosed\(p, tab\)/);
  const drop = src.slice(src.indexOf('function dropTab'), src.indexOf("ipcMain.handle('tabs:add'"));
  assert.match(drop, /asleep\.delete\(id\)/);
});

test('closedEntry: the closed session keeps its own title and is listed under closed, per session', () => {
  const project = { id: 'p', name: 'Proj', dir: '/x/proj' };
  const e1 = S.closedEntry({ project, tab: { n: 1, dir: '/x/proj' }, sessionId: 's1', info: { title: 'First topic' }, now: 5 });
  const e2 = S.closedEntry({ project, tab: { n: 2 }, sessionId: 's2', info: { prompt: 'Second prompt' }, names: {}, now: 6 });
  const e3 = S.closedEntry({ project, tab: { n: 3 }, sessionId: 's3', info: null, names: { s3: 'Mine' }, now: 7 });
  assert.deepEqual([e1.title, e2.title, e3.title], ['First topic', 'Second prompt', 'Mine']);
  assert.ok([e1, e2, e3].every((e) => e.closed === true));
  const recent = S.normalizeRecent([e1, e2], ['p']);
  const out = S.listSessions({ projects: [project], status: [], recent: recent.map((r) => ({ ...r })) })[0];
  assert.deepEqual(out.closed.map((c) => c.title).sort(), ['First topic', 'Second prompt']);
  assert.equal(out.recent.length, 0);
});

test('listSessions: two tabs resolving to one session id never show the same title; each keeps its own', () => {
  const projects = [{ id: 'p', name: 'Proj', dir: '/x', tabs: [{ n: 2 }] }];
  const status = [{ id: 'p', isRunning: true, tabs: [{ n: 2, isRunning: true }] }];
  const infos = { p: { sessionId: 'a', title: 'Old topic' }, 'p:2': { sessionId: 'a', title: 'Old topic' } };
  const same = S.listSessions({ projects, status, recent: [], infoOf: (id) => infos[id] })[0].running;
  assert.equal(same[0].title, 'Old topic');
  assert.equal(same[1].title, '');
  infos['p:2'] = { sessionId: 'b', title: 'New topic' };
  const diff = S.listSessions({ projects, status, recent: [], infoOf: (id) => infos[id] })[0].running;
  assert.deepEqual(diff.map((r) => r.title), ['Old topic', 'New topic']);
});

test('claimSession: the first tab owns a session id; a second tab reporting it gets none until the owner ends', () => {
  const owners = new Map();
  let alive = new Set(['p', 'p:2']);
  const ok = (id) => alive.has(id);
  assert.equal(S.claimSession(owners, 'p', 'a', ok), true);
  assert.equal(S.claimSession(owners, 'p:2', 'a', ok), false);
  assert.equal(S.claimSession(owners, 'p', 'a', ok), true);
  assert.equal(S.claimSession(owners, 'p:2', 'b', ok), true);
  alive = new Set(['p:2']);   // the owner ended
  assert.equal(S.claimSession(owners, 'p:2', 'a', ok), true);
});
