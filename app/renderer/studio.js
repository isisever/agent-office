// Studio experience (contract v3.120): an optional layout in the same window, like Claude Desktop's Code view.
// body.studio hides the Office (scene, left panel, tab strip, style.css); this module adds Studio's own sidebar and its
// start screen. The main region is the existing #terminal: the active session's chat view (or its terminal on Windows,
// where GUI chat is off) as the Office shows it, so no chat is rendered twice. Switching back removes body.studio and
// the Office is as it was: panes, tabs and sessions are never touched here.
// Every text from main (project, session, device and account names) is put in with textContent.

import { studioGroups, currentProjectId, startProjectValue, filterPalette, expandProject, sessionNames, canCloseSession, parseGroupKeys, groupKey, toggleKey } from '../src/studio-view.mjs';
import { showAccountTags, projectRowView, projectHeadState, sessionRowState, newlyNeedingYou, escClearsFilter, projectClickTarget, recentPage, RECENT_PAGE, canRemoveRow } from '../src/studio-projects.mjs';
import { trackNeedsFade } from '../src/project-groups.mjs';
import { GROUP_COLORS, groupCss } from '../src/project-groups.mjs';
import { guardNameInput } from '../src/inline-name.mjs';
import { groupRollup, groupToReveal } from '../src/studio-rollup.mjs';
import { pinnedRows, isPinned } from '../src/studio-pins.mjs';
import { studioSections, pinSections, planMove, dropSide, groupNameOf, focusTargetId, GROUP_MAX, dropOnGroup } from '../src/studio-order.mjs';
import { rdConnectState, rdDenyReason } from '../src/rd-connect.mjs';
import { icon } from './studio-icons.js';
import { openMenu } from './studio-menu.js';
import { modePicker } from './mode-picker.js';
import { meterView, amountText } from '../src/economy-view.mjs';
import { mountSettingsPage } from './studio-settings.js';
import { mountTeamPage } from './studio-team.js';
import { fillAvatar } from './avatar-view.js';
import { teamGroups, projectTeam, whoOptions, whoLabel, whoPlan } from '../src/studio-team.mjs';
import { hasText } from './i18n.js';
import { pastedImageFiles, createImageKeeper, canStart, B64_MAX, EDGE_MAX } from '../src/start-images.mjs';
import { anchorAbove } from '../src/menu-anchor.mjs';
import { onValueChange } from '../src/quota-menu.mjs';
import { costText, costTip } from './sidebar.js';
import { engineLabelKey, costChipVisible, chatLock } from '../src/studio-row.mjs';
import { handoffMenuModel, ownerOf, handoffBanner, bannerVisible, percent } from '../src/studio-handoff.mjs';
import { accountChoices, accountToSet, pickerUseful } from '../src/studio-account-picker.mjs';
import { displayTitle } from '../src/session-title.mjs';
import { relativeTime, firstName, START_MODELS, START_MODES, startPlan, startPickers, startModeDefault, renameText, defaultModelName } from '../src/studio-ux.mjs';
import { syncSelect, setProp } from './select-sync.js';
import { remoteOpenArgs, acceptOpenRemote, OPEN_REMOTE_EVENT } from '../src/studio-remote-chat.mjs';
import { remoteGroups, remoteState, machineTag, rowOpButtons } from '../src/studio-remote.mjs';
import { mountRemoteView } from './remote-view.js';
import { mountWorkerView } from './worker-view.js';

const REFRESH_MS = 5000;   // v3.120 Studio UX: the rows' live state (working, waiting) and the header follow within 5 s
const THEME_KEY = 'ao.studio.theme';   // Studio's own light / dark choice ('system' | 'light' | 'dark', this window only)
const OPEN_KEY = 'ao.studio.openProjects';   // v3.150 the projects the person expanded (all others start collapsed)

/** @param {string} tag @param {Record<string, any>} [props] @param {...(Node | string | null | false | undefined)} kids */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'hidden') e.hidden = Boolean(v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

/**
 * @typedef {{ id: string, label: string, keywords?: string, run: () => void }} StudioCommand
 * @param {{
 *   api: any, t: (key: string, vars?: Record<string, any>) => string, modLabel: string,
 *   hooks: {
 *     addProject?: () => void,
 *     removeProject?: (projectId: string) => Promise<void>,
 *     changeFolder?: (projectId: string) => Promise<any>,
 *     selectSession: (projectId: string, n: number) => void, newSession: (projectId: string) => void,
 *     closeSession: (projectId: string, n: number) => void,
 *     selectProject: (projectId: string) => void, selectHq: () => void, teamChats?: any, openBoard: (tab?: string) => void,
 *     openOfficeSettings: () => void, sidebar: () => any, showPanel: (selector: string) => boolean,
 *     appInfo: () => { version: string | null, ready: string | null }, installUpdate: () => void, toggle: () => void,
 *     openWhatsNew?: () => void,
 *     openSetup?: () => void,
 *     openFloat?: (selector: string) => boolean, closeFloat?: (selector: string) => void,
 *     setSceneTeam?: (team: { members: any[], onOpen: (id: string) => void, onMore: (x: number, y: number) => void } | null) => void,
 *     openDesk: (projectId: string, staffId: string) => Promise<string | null>, startDesk: (projectId: string, staffId: string, text: string, images?: { type: string, data: string }[]) => Promise<{ ok: boolean, failed?: { step: string, why: string, detail: string } }>, activePty: () => string | null, hasSession: () => boolean,
 *     startSession: (projectId: string, plan: { tabMode: 'same' | 'worktree', settings: [string, string][], reuseN?: number }, text: string, images?: { type: string, data: string }[]) => Promise<{ ok: boolean, n: number, failed?: { step: string, why: string, detail: string } }>,
 *     projectSettings: (projectId: string) => void, showAccounts: () => void, isMac: boolean,
 *     commands: (projectId: string) => StudioCommand[],
 *     saveMember: (form: any) => Promise<any>, removeMember: (id: string) => Promise<any>, reloadTeam: () => Promise<any>,
 *     teamTools: () => Promise<{ id: string, name: string }[]>,
 *   },
 * }} o
 */
/** v3.122 the Office's floating panels outside the sidebar that studio.showPanel can show (hooks.openFloat opens them). */
export const FLOATS = Object.freeze(['#usage-panel', '#machines-panel']);

export function mountStudio({ api, t, modLabel, hooks }) {
  if (!api?.studio) return null;
  let on = false;
  /** @type {any} */
  let view = { user: { name: '', email: '', account: '' }, projects: [] };
  /** @type {any[]} */
  let devices = [];
  /** v1.1 HQ tasks waiting on the person (the Board's Needs-you column), pushed by main on every board change */
  let needsYouCount = 0;
  let picked = '';   // the project the person last chose in the sidebar (⌘1…9 and ⌘N act on it)
  let query = '';
  let timer = 0;
  let soon = 0;
  // v3.150 projects start collapsed: only the expanded ones are stored; `closed` keeps the Set-like shape the view expects
  const openIds = (() => { try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]')); } catch { return new Set(); } })();
  const closed = /** @type {Set<string>} */ (/** @type {unknown} */ ({
    has: (/** @type {string} */ id) => !openIds.has(id),
    add: (/** @type {string} */ id) => { openIds.delete(id); return closed; },
    delete: (/** @type {string} */ id) => { const was = !openIds.has(id); openIds.add(id); return was; },
  }));
  const saveClosed = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...openIds])); } catch { /* storage off */ } };

  const search = /** @type {HTMLInputElement} */ (el('input', { type: 'search', class: 'st-search', oninput: () => { query = search.value.trim(); draw(); },
    onkeydown: (/** @type {KeyboardEvent} */ e) => { if (escClearsFilter(e.key, search.value)) { e.preventDefault(); e.stopPropagation(); search.value = ''; query = ''; draw(); } } }));
  const newLabel = el('span', { class: 'st-title' });
  const newBtn = el('button', { class: 'st-new st-row', onclick: () => newSession() }, el('span', { class: 'st-new-icon' }, icon('plus', 14)), newLabel);
  const pins = el('div', { class: 'st-pins' });
  const lists = el('div', { class: 'st-lists' });
  const machines = el('div', { class: 'st-machines' });
  const handoffBox = el('div', { class: 'st-handoffs', role: 'status' });
  const account = el('div', { class: 'st-account' });
  const searchBox = el('label', { class: 'st-searchbox' }, icon('search', 14), search);
  const bar = el('aside', { id: 'studio-sidebar', hidden: true }, newBtn, searchBox, handoffBox, pins, lists, machines, account);
  const greeting = el('p', { class: 'st-greeting' });
  // v3.120 Studio UX start screen: a centered composer with the project, its account, branch or new worktree, model
  // and permission mode; sending starts the session with those choices (tabs:add, then chat:setting, then the prompt)
  const startText = /** @type {HTMLTextAreaElement} */ (el('textarea', { class: 'st-start-input', rows: '3' }));
  const startProject = /** @type {HTMLSelectElement} */ (el('select', { class: 'st-start-pick', onchange: () => { picked = startProject.value; startChoice = picked; hooks.selectProject(picked); startModeTouched = false; startMode.value = ''; draw(); } }));
  const startAccount = el('span', { class: 'st-start-account' });
  const startWorktree = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox' }));
  const startWtLabel = el('span', {});
  const startModel = /** @type {HTMLSelectElement} */ (el('select', { class: 'st-start-pick' }));
  const startMode = /** @type {HTMLSelectElement} */ (el('select', { class: 'st-start-pick' }));
  const startWho = /** @type {HTMLSelectElement} */ (el('select', { class: 'st-start-pick st-start-who' }));   // v3.122 Who? Me or a member
  const startSend = /** @type {HTMLButtonElement} */ (el('button', { class: 'st-start-send', type: 'submit' }, icon('send', 16)));
  const startWhoAv = el('span', { class: 'st-who-avatar', hidden: true, 'aria-hidden': 'true' });   // the picked member's avatar
  const startNote = el('div', { class: 'st-start-note', role: 'status' });
  // images pasted before the session exists: kept here and sent with the first message (ready ones, and reads in flight)
  let startBusy = false;
  const startImgBar = el('div', { class: 'chat-images-bar st-start-images', hidden: true });
  const startForm = el('form', { class: 'st-start-box', onsubmit: (/** @type {Event} */ e) => { e.preventDefault(); sendStart(); } },
    startImgBar,
    startText,
    el('div', { class: 'st-start-row' },
      startProject, startWhoAv, startWho, startAccount, el('label', { class: 'st-start-wt' }, startWorktree, startWtLabel),
      el('span', { class: 'st-start-gap' }), startModel, startMode, startSend));
  const b64Of = (/** @type {string} */ url) => url.slice(url.indexOf(',') + 1);
  const readUrl = (/** @type {Blob} */ blob) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result || '')); r.onerror = () => bad(r.error); r.readAsDataURL(blob); });
  /** An image as it goes out: as it is within the API's limits, else scaled down (long side 2000 px, JPEG). */
  async function prepareImage(/** @type {File} */ f) {
    const url = /** @type {string} */ (await readUrl(f));
    const bmp = await window.createImageBitmap(f).catch(() => null);
    if (!bmp) return null;
    const big = Math.max(bmp.width, bmp.height);
    if (b64Of(url).length <= B64_MAX && big <= EDGE_MAX) { bmp.close?.(); return { type: f.type, data: b64Of(url) }; }
    const k = Math.min(1, 2000 / big);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d')?.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    const data = b64Of(c.toDataURL('image/jpeg', 0.85));
    return data.length <= B64_MAX ? { type: 'image/jpeg', data } : null;
  }
  function drawStartImages() {
    startImgBar.replaceChildren(...startImages.map((im, i) => el('span', { class: 'chat-image-chip' },
      el('img', { src: `data:${im.type};base64,${im.data}`, alt: t('chat.imageAlt') }),
      el('button', { class: 'chat-image-x', type: 'button', title: t('chat.imageRemove'), onclick: () => { startKeeper.remove(i); startText.focus(); } }, '✕'))));
    startImgBar.hidden = !startImages.length;
  }
  const startKeeper = createImageKeeper({
    prepare: prepareImage,
    isBusy: () => startBusy,
    onChange: () => drawStartImages(),
    onNote: (why) => { startNote.textContent = why === 'busy' ? t('studio.start.starting') : t(`chat.why.${why}`); },
  });
  const startImages = startKeeper.items;
  startText.addEventListener('paste', (e) => {
    const files = pastedImageFiles(e.clipboardData?.files);
    if (!files.length) return;   // text: the textarea's own paste
    if (!(e.clipboardData?.getData('text/plain') || '').trim()) e.preventDefault();
    startKeeper.add(files);
  });
  const startModeUi = modePicker(startMode);
  let fullAccessDefault = false;   // prefs.fullAccessDefault: the start screen preselects Full access
  let startChoice = '';   // the project chosen in the start screen's own picker: it sticks until sent or a new start screen opens, the sidebar's active project never overwrites it
  let startModeTouched = false;    // the person picked a mode themselves: the default no longer applies
  startMode.addEventListener('change', () => { startModeTouched = true; });
  const start = el('div', { id: 'studio-start', hidden: true }, greeting, startForm, startNote);
  startText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendStart(); }
    else if (e.key === 'Escape' && hooks.hasSession()) { e.preventDefault(); starting = false; draw(); }
  });
  let starting = false;   // ⌘N / + New session: the start screen over the current session until sent or left
  // v3.120 Studio UX header: in the title bar, the session's name (renamed in place with /rename), chips for the
  // project, branch and account, and the session's state; the Office's own title bar items are only hidden (studio.css)
  const headTitle = el('span', { class: 'st-head-title', tabindex: '0', role: 'button' });
  const headChips = el('span', { class: 'st-head-chips' });
  const headState = el('span', { class: 'st-head-state' });
  const header = el('div', { id: 'studio-header', hidden: true }, headTitle, headChips, headState);
  headTitle.addEventListener('click', () => renameStart());
  headTitle.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); renameStart(); } });
  document.getElementById('titlebar')?.append(header);
  document.getElementById('body')?.prepend(bar);
  // Collapsible sidebar, like the scene's arrow: the state is kept per viewer in localStorage; the strip stays to reopen
  const SIDE_KEY = 'studioSidebarCollapsed';
  const sideToggleKey = (/Mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl') + '+Shift+B';   // the View menu's accelerator (main.js)
  const sideToggle = /** @type {HTMLButtonElement} */ (el('button', { id: 'studio-sidebar-toggle', type: 'button', hidden: true }));
  const setSideCollapsed = (/** @type {boolean} */ collapsed) => {
    document.body.classList.toggle('studio-side-collapsed', collapsed);
    try { localStorage.setItem(SIDE_KEY, collapsed ? '1' : '0'); } catch { /* storage off */ }
    sideToggle.replaceChildren(icon('sidebar', 16));
    // One toggle that never moves: first item of the top toolbar, outside the sidebar, so it stays when collapsed
    if (sideToggle.parentElement !== header) header.prepend(sideToggle);
    sideToggle.title = sideToggle.ariaLabel = t(collapsed ? 'studio.showSidebarTip' : 'studio.hideSidebarTip', { key: sideToggleKey });
    bar.toggleAttribute('inert', collapsed);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 220);   // refit the terminal once the width settled
  };
  const flipSide = () => setSideCollapsed(!document.body.classList.contains('studio-side-collapsed'));
  sideToggle.addEventListener('click', flipSide);
  try { setSideCollapsed(localStorage.getItem(SIDE_KEY) === '1'); } catch { setSideCollapsed(false); }
  document.getElementById('terminal')?.append(start);
  // v3.122 Studio's Settings page (renderer/studio-settings.js), in the main region over the chat
  const settingsPage = mountSettingsPage({
    el, t, host: /** @type {HTMLElement} */ (document.getElementById('terminal') || document.body),
    studioTheme: () => studioTheme(), setStudioTheme: (v) => setStudioTheme(v),
    hooks: { sidebar: hooks.sidebar, showPanel: hooks.showPanel, selectHq: hooks.selectHq, openBoard: hooks.openBoard, appInfo: hooks.appInfo, installUpdate: hooks.installUpdate, openWhatsNew: hooks.openWhatsNew, openSetup: hooks.openSetup, openTeam: () => openTeam() },
  });
  // v3.124 Studio's Team page (renderer/studio-team.js), in the main region like Settings
  const teamPage = mountTeamPage({
    el, t, host: /** @type {HTMLElement} */ (document.getElementById('terminal') || document.body),
    hooks: {
      teamData: () => teamInfo(),
      accounts: () => { try { return hooks.sidebar()?.accountList?.() || []; } catch { return []; } },
      waiting: () => waitingDesks(),
      currentProject: () => currentId() || '',
      teamControl: () => /** @type {HTMLInputElement | null} */ (hooks.sidebar()?.settingControl?.('team')?.control || null),
      save: (form) => hooks.saveMember(form),
      remove: (id) => hooks.removeMember(id),
      reload: () => hooks.reloadTeam(),
      editMember: (m) => hooks.sidebar()?.editMember?.(m),
      openWizard: () => openWizard(),
      openDesk: (projectId, staffId) => { teamPage.close(); hooks.openDesk(projectId, staffId); },
      tools: () => hooks.teamTools(),
    },
  });
  /** v3.124 the Team page at a tab ('members', 'roles', 'departments'); the Office's Team panel outside Studio. */
  function openTeam(/** @type {string} */ tab = '', /** @type {string} */ scope = '') {
    if (!on) { hooks.showPanel('#sb-panel-team'); return; }
    menu.hidden = true;
    closePalette();
    hidePanel();
    settingsPage.close();
    teamPage.open(tab, scope);
  }
  /** v3.124 the role wizard as Studio's chat sheet; a saved role goes on to the Team page's hire sheet. */
  function openWizard() {
    hooks.sidebar()?.openRoleWizard?.({
      studio: on,
      addMember: !on ? undefined : (/** @type {string} */ roleId, /** @type {any} */ role) => {
        menu.hidden = true;
        closePalette();
        hidePanel();
        settingsPage.close();
        teamPage.hire(role || { id: roleId });
      },
    });
  }
  /** v3.131 the board (Board or Reports tab) in the main region; pages and panels over it close. */
  function openBoard(/** @type {string} */ tab = 'board') {
    menu.hidden = true;
    closePalette();
    hidePanel();
    settingsPage.close();
    teamPage.close();
    hooks.openBoard(tab);
  }
  function openSettings(/** @type {string} */ section = '', /** @type {string} */ project = '') {
    if (!on) { hooks.openOfficeSettings(); return; }
    menu.hidden = true;
    closePalette();
    hidePanel();
    teamPage.close();
    settingsPage.open(section, project);
  }
  /** @type {any} */
  let shown = null;   // the active session's row (header)

  const currentId = () => currentProjectId(view.projects, picked);
  const noteCurrent = onValueChange(() => hooks.currentChanged?.());
  const current = () => view.projects.find((/** @type {any} */ p) => p.id === currentId()) || null;
  /** The current project's running sessions, in the order ⌘1…9 picks them (filtered by the search like the list). */
  const shownSessions = () => studioGroups(view.projects, { query, currentId: currentId() }).find((g) => g.current)?.running || [];

  /** ⌘N, + New session (and ⌘⇧N with a new worktree): the start screen for the current project. */
  function newSession(/** @type {{ worktree?: boolean, projectId?: string }} */ o = {}) {
    if (o.projectId) picked = o.projectId;
    startChoice = '';
    if (!currentId()) return;
    expandProject(closed, currentId()); saveClosed();   // v3.140 a collapsed project opens so its sessions stay listed
    teamPage.close();
    starting = true;
    startModeTouched = false; startMode.value = '';   // a fresh start screen: the app-wide default applies again
    startWorktree.checked = o.worktree === true;
    startNote.textContent = '';
    draw();
    startText.focus();
  }
  // v3.120 the tab a failed start created (its project and tab mode): sending again uses it, never a second tab
  /** @type {{ projectId: string, tabMode: string, n: number } | null} */
  let startTab = null;
  async function sendStart() {
    const id = startProject.value || currentId();
    await startKeeper.ready();   // an image pasted a moment ago goes with this message
    const text = startText.value.trim();
    if (!id || !canStart(text, startImages.length) || startBusy) return;
    const images = startImages.slice();
    startBusy = true;
    startSend.disabled = true;
    startNote.textContent = t('studio.start.starting');
    const td = teamInfo();
    const who = whoPlan(startWho.value, id, td?.staff || [], td?.projects || []);
    if (who.kind === 'stale') {   // the picked member is gone or no longer allowed here: never run it as Me
      startBusy = false;
      startSend.disabled = false;
      startNote.textContent = t('studio.team.whoStale');
      draw();
      startText.focus();
      return;
    }
    if (who.kind === 'desk') {
      /** @type {{ ok: boolean, failed?: { step: string, why: string, detail: string } }} */
      let r = { ok: false };
      try { r = await hooks.startDesk(who.projectId, who.staffId, text, images); } catch (e) { console.error(e); }
      startBusy = false;
      startSend.disabled = false;
      if (r.ok) { startKeeper.clear(); startText.value = ''; startNote.textContent = ''; starting = false; startChoice = ''; startModeTouched = false; startMode.value = ''; picked = id; expandProject(closed, id); saveClosed(); refresh(); return; }
      // the prompt was not sent: it stays in the box, and the note names why
      if (!startText.value.trim()) startText.value = text;
      const f = r.failed;
      const why = f && (f.detail || t(`studio.start.why.${f.why}`));
      startNote.textContent = f && f.step === 'prompt' ? t('studio.team.deskPromptFailed', { why }) : t('studio.team.deskFailed');
      startText.focus();
      return;
    }
    const plan = startPlan({ worktree: startWorktree.checked, model: startModel.value, mode: startMode.value }, [...startModel.options].filter((o) => !o.disabled).map((o) => o.value), startLists.get(id)?.caps || null);
    const reuseN = startTab && startTab.projectId === id && startTab.tabMode === plan.tabMode ? startTab.n : 0;
    /** @type {{ ok: boolean, n: number, failed?: { step: string, why: string, detail: string } }} */
    let r = { ok: false, n: 0 };
    try { r = await hooks.startSession(id, { ...plan, reuseN }, text, images); } catch (e) { console.error(e); }
    startBusy = false;
    startSend.disabled = false;
    if (r.ok) { startTab = null; startKeeper.clear(); startText.value = ''; startNote.textContent = ''; starting = false; startChoice = ''; startModeTouched = false; startMode.value = ''; picked = id; expandProject(closed, id); saveClosed(); refresh(); return; }
    startTab = r.n ? { projectId: id, tabMode: plan.tabMode, n: r.n } : null;
    // the prompt was not sent: it stays in the box, and the note names the step that failed and why
    if (!startText.value.trim()) startText.value = text;
    const f = r.failed;
    // each key in its own call: the locale test's key scanner does not read a t() nested inside another t()
    const stepLabel = !f ? '' : f.step === 'model' ? t('studio.start.step.theModel') : f.step === 'mode' ? t('studio.start.step.mode') : t('studio.start.step.prompt');
    const why = f && (f.detail || t(`studio.start.why.${f.why}`));
    startNote.textContent = f && f.step !== 'tab'
      ? t('studio.start.stepFailed', { step: stepLabel, why })
      : t('studio.start.failed');
    starting = true;
    draw();
    startText.focus();
  }
  /**
   * The header's title becomes a text box; Enter renames the session with /rename (v3.118 title order), Esc keeps it.
   * A GUI chat takes /rename as a message (Claude Code runs it locally: no turn, no restart); a terminal tab gets it
   * typed. A rename never moves or restarts the session.
   */
  function renameStart() {
    const pty = hooks.activePty();
    if (!shown || !pty || headTitle.querySelector('input')) return;
    const box = /** @type {HTMLInputElement} */ (el('input', { class: 'st-head-input', value: shown.title || '', maxlength: '120' }));
    const done = async (/** @type {boolean} */ save) => {
      const name = renameText(box.value);
      box.remove();
      draw();
      if (!save || !name || name === shown?.title) return;
      try {
        if (shown?.sessionId) await api.studio.renameSession(shown.sessionId, name);
        const r = await api.chat.rename(pty, name);
        if (r === 'terminal') await api.chat.send(pty, `/rename ${name}`);
      } catch (e) { console.error(e); }
      setTimeout(refresh, 800);
    };
    box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(true); } else if (e.key === 'Escape') { e.preventDefault(); done(false); } });
    box.addEventListener('blur', () => { if (box.isConnected) done(false); });
    headTitle.replaceChildren(box);
    box.focus();
    box.select();
  }
  const rel = (/** @type {number} */ at) => relativeTime(at, Date.now(), document.documentElement.lang || navigator.language, t('studio.now'));
  /** The outlined "Needs you" label (text, not only colour). */
  const needsLabel = (/** @type {string} */ text, /** @type {string} */ title) => el('span', { class: 'st-wait', title }, text);
  /** Row aria-label: "name, state". */
  const rowAria = (/** @type {string} */ name, /** @type {string} */ state) => t('studio.rowState', { name, state });
  /** A session's live state: a spinner while a turn runs, a badge while an approval or a question waits. */
  function stateEl(/** @type {any} */ s) {
    if (s.waiting) return needsLabel(t('studio.waitingShort'), t('studio.waiting'));
    if (s.busy) return el('span', { class: 'st-spin', role: 'img', 'aria-label': t('studio.working'), title: t('studio.working') });
    return null;
  }
  async function open(/** @type {string} */ projectId, /** @type {any} */ ref) {
    picked = projectId;
    starting = false;
    teamPage.close();
    const r = await api.studio.open(projectId, ref).catch(() => null);
    if (r?.ok) { picked = r.projectId; hooks.selectSession(r.projectId, r.n); }
    refresh();
    return Boolean(r?.ok);
  }
  /** A short note at the bottom left that fades after a few seconds (a failed pin, a pin that cannot be opened). */
  function toast(/** @type {string} */ text) {
    const note = el('div', { class: 'st-ctx st-sleep-note', role: 'status', style: 'left:16px;bottom:16px;top:auto;padding:8px 12px' }, text);
    document.body.append(note);
    setTimeout(() => note.remove(), 4000);
  }

  /** A running session's own stop button: the same interrupt as the chat's Stop (src/stop-tasks.js). Only while its turn runs. */
  function stopBtn(/** @type {any} */ g, /** @type {any} */ s) {
    if (!s.busy || !api.studio?.stopTasks) return null;
    return el('button', { class: 'st-x st-stop', title: t('studio.stopTask'), 'aria-label': t('studio.stopTask'),
      onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); api.studio.stopTasks(g.id, s.ptyId).catch(() => null); setTimeout(refresh, 600); } }, icon('stop', 12));
  }
  /** Busy turns plus running workers per project (studio:runningCount), refreshed with the session list. */
  const stopCounts = /** @type {Map<string, number>} */ (new Map());
  async function loadStopCounts() {
    if (!api.studio?.runningCount) return;
    const ids = (view.projects || []).filter((/** @type {any} */ g) => g && !g.remote && !g.hq).map((/** @type {any} */ g) => g.id);
    let changed = false;
    const seen = new Set(ids);
    for (const id of [...stopCounts.keys()]) if (!seen.has(id)) { stopCounts.delete(id); changed = true; }
    await Promise.all(ids.map(async (/** @type {string} */ id) => {
      const n = Number(await api.studio.runningCount(id).catch(() => 0)) || 0;
      if ((stopCounts.get(id) || 0) !== n) { stopCounts.set(id, n); changed = true; }
    }));
    if (changed) draw();
  }
  /** The project header's "Stop all": only while something of THIS project runs; one confirmation that states the count. */
  function stopAllBtn(/** @type {any} */ g) {
    const n = Math.max(stopCounts.get(g.id) || 0, (g.running || []).filter((/** @type {any} */ s) => s.busy).length);
    if (!n || !api.studio?.stopTasks) return [];
    return [rowIconBtn(icon('stop', 13), t('studio.stopAll', { n: String(n) }), () => {
      if (!window.confirm(t('studio.stopAllConfirm', { n: String(n), name: g.name }))) return;
      api.studio.stopTasks(g.id).catch(() => null);
      setTimeout(refresh, 600);
    })];
  }
  /** v3.140 the × on a session row: the Office's own close-tab handler (it asks first, also when the session is busy). */
  function closeBtn(/** @type {any} */ g, /** @type {any} */ s) {
    if (!canCloseSession(s)) return null;
    return el('button', { class: 'st-x', title: t('app.closeTab'), 'aria-label': t('app.closeTab'),
      onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); hooks.closeSession(g.id, s.n); setTimeout(refresh, 300); } }, icon('close', 12));
  }
  // v3.157 right-click a session row → Rename (inline): Enter saves, Esc cancels, empty = the automatic title again.
  // The name is kept per Claude session id in the app's state.json (studio:renameSession); a running session that has
  // no id yet falls back to the header's /rename. `renaming` survives the sidebar's redraws (the box is rebuilt each time).
  /** @type {{ key: string, value: string, focus: boolean } | null} */
  let renaming = null;
  const ctx = el('div', { class: 'st-menu st-ctx', role: 'menu', hidden: true });
  document.body.append(ctx);
  const closeCtx = () => { ctx.hidden = true; };
  function sessionMenu(/** @type {MouseEvent} */ e, /** @type {string} */ key, /** @type {string} */ name, /** @type {string} */ sid, /** @type {string} */ pty, /** @type {string} */ projectId = '') {
    e.preventDefault();
    e.stopPropagation();
    const pinned = isPinned(view.sessionPins, sid);
    const canPin = Boolean(sid && projectId && api.studio?.setSessionPin);
    ctx.replaceChildren(el('button', { class: 'st-menu-item', role: 'menuitem', type: 'button',
      onclick: () => { closeCtx(); renaming = { key, value: name, focus: true }; draw(); } }, icon('edit', 14), el('span', { class: 'st-title' }, t('studio.renameSession'))),
    ...(canPin ? [el('button', { class: 'st-menu-item', role: 'menuitem', type: 'button',
      onclick: () => { closeCtx(); toggleSessionPin({ sessionId: sid, projectId, title: name }, !pinned); } }, icon('pin', 14), el('span', { class: 'st-title' }, pinned ? t('studio.unpin') : t('studio.pin')))] : []),
    ...(projectId && api.projects?.exportSession ? [el('button', { class: 'st-menu-item', role: 'menuitem', type: 'button',
      onclick: () => { closeCtx(); void api.projects?.exportSession?.(projectId, sid); } }, icon('device', 14), el('span', { class: 'st-title' }, t('main.moveSession')))] : []));
    ctx.hidden = false;
    ctx.dataset.sid = sid;
    ctx.dataset.pty = pty;
    const r = ctx.getBoundingClientRect();
    const vp = { width: window.innerWidth, height: window.innerHeight };
    ctx.style.left = `${Math.min(e.clientX, Math.max(8, vp.width - r.width - 8))}px`;
    ctx.style.top = `${Math.min(e.clientY, Math.max(8, vp.height - r.height - 8))}px`;
  }
  /** Pins or unpins a session in main's state (studio:setSessionPin); a refusal shows the same note as a failed project pin. */
  function toggleSessionPin(/** @type {{ sessionId: string, projectId: string, title: string }} */ entry, /** @type {boolean} */ pin) {
    Promise.resolve(api.studio?.setSessionPin?.(entry, pin)).then((/** @type {any} */ r) => { if (r && r.ok === false) throw new Error('refused'); }).catch(() => toast(t('studio.pinFailed'))).then(refresh);
  }
  async function saveName(/** @type {string} */ sid, /** @type {string} */ pty, /** @type {string} */ value) {
    const name = renameText(value);
    try {
      if (sid) await api.studio.renameSession(sid, name);
      else if (name && pty) { const r = await api.chat.rename(pty, name); if (r === 'terminal') await api.chat.send(pty, `/rename ${name}`); }
    } catch (e) { console.error(e); }
    refresh();
  }
  /** The row's title: the name, or the inline box while this row is being renamed. */
  function titleEl(/** @type {string} */ key, /** @type {string} */ name, /** @type {string} */ sid, /** @type {string} */ pty) {
    if (renaming?.key !== key) return el('span', { class: 'st-title' }, name);
    const st = renaming;
    const box = /** @type {HTMLInputElement} */ (el('input', { class: 'st-row-input', value: st.value, maxlength: '120', 'aria-label': t('studio.renameSession') }));
    const end = (/** @type {boolean} */ save) => { if (renaming !== st) return; renaming = null; if (box.isConnected) box.remove(); draw(); if (save) saveName(sid, pty, box.value); };
    box.addEventListener('input', () => { st.value = box.value; });
    box.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); end(true); } else if (e.key === 'Escape') { e.preventDefault(); end(false); } });
    box.addEventListener('blur', () => { if (box.isConnected && renaming === st && !st.focus) end(true); });
    if (st.focus) setTimeout(() => { st.focus = false; box.focus(); box.select(); }, 0);
    return box;
  }
  document.addEventListener('mousedown', (e) => { if (!ctx.hidden && !(e.target instanceof Node && ctx.contains(e.target))) closeCtx(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ctx.hidden) closeCtx(); });
  window.addEventListener('blur', closeCtx);
  /** The member a session belongs to: name with the role small beside it (rows carry `staff` and `role` when it is a desk). */
  function memberTag(/** @type {any} */ s) {
    return s.staff && s.staff !== s.title ? el('span', { class: 'st-member', title: [s.staff, s.role].filter(Boolean).join(' · ') }, s.staff, s.role ? el('small', {}, ` · ${s.role}`) : null) : null;
  }
  /** Title plus member: with a member the two stack in one column (one-line title, muted member line beneath); otherwise just the title. */
  function titleBlock(/** @type {HTMLElement} */ title, /** @type {any} */ s) {
    const tag = memberTag(s);
    return tag ? el('span', { class: 'st-main' }, title, tag) : title;
  }
  function sessionRow(/** @type {any} */ g, /** @type {any} */ s, /** @type {number} */ i, /** @type {string} */ name) {
    const active = hooks.activePty() === s.ptyId && !rview?.active() && !wview?.active();
    const rs = sessionRowState(s);
    const live = stateEl(s);
    const key = `run:${s.ptyId}`;
    const stateText = rs === 'needs' ? t('studio.waitingShort') : rs === 'working' ? t('studio.working') : rs === 'asleep' ? t('studio.asleep') : '';
    return el('div', { class: `st-row st-session${active ? ' active' : ''}${rs === 'needs' ? ' st-needs' : ''}${rs === 'asleep' ? ' st-asleep' : ''}`, title: [name, s.label, s.branch, rs === 'asleep' ? t('studio.asleep') : ''].filter(Boolean).join(' · '),
      ...(stateText ? { 'aria-label': rowAria(name, stateText) } : {}),
      onclick: () => { if (renaming?.key !== key) open(g.id, { n: s.n }); },
      oncontextmenu: (/** @type {MouseEvent} */ e) => sessionMenu(e, key, s.title || '', s.sessionId || '', s.ptyId, g.id) },
      rs === 'working' ? live : null,
      rs === 'asleep' ? el('span', { class: 'st-moon', 'aria-hidden': 'true' }, icon('moon', 11)) : null,
      titleBlock(titleEl(key, name, s.sessionId || '', s.ptyId), s),
      rs === 'needs' ? live : null,
      s.at ? el('span', { class: 'st-time' }, rel(s.at)) : null,
      stopBtn(g, s),
      closeBtn(g, s),
      g.current && i < 9 ? el('span', { class: 'st-key' }, `${modLabel}${i + 1}`) : null);
  }
  // v3.185 sessions the person closed: one collapsed line with a count (the open state is remembered on this computer)
  const CLOSED_KEY = 'ao.studio.closedOpen';
  const closedOpen = (() => { try { return new Set(JSON.parse(localStorage.getItem(CLOSED_KEY) || '[]')); } catch { return new Set(); } })();
  // the Recent group is open by default; the projects whose Recent group the person collapsed are remembered per project
  const RECENT_KEY = 'ao.studio.recentCollapsed';
  const recentCollapsed = parseGroupKeys(localStorage.getItem(RECENT_KEY));
  /** @type {Map<string, number>} */
  const recentShown = new Map();
  function recentBlock(/** @type {any} */ g) {
    const k = groupKey(g.id, 'recent');
    const shut = recentCollapsed.has(k);
    const head = el('div', { class: 'st-sub st-closed-head', role: 'button', tabindex: '0', 'aria-expanded': String(!shut),
      onclick: () => { toggleKey(recentCollapsed, k); try { localStorage.setItem(RECENT_KEY, JSON.stringify([...recentCollapsed])); } catch { /* storage off */ } refresh(); },
      onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); /** @type {HTMLElement} */ (e.currentTarget).click(); } } },
    el('span', { class: 'st-head-chev', 'aria-hidden': 'true' }, icon('chevron', 12)), `${t('studio.recent')} (${g.recent.length})`);
    if (shut) return [head];
    // paged: RECENT_PAGE rows first, "Show more" reveals the next page (kept for this window only); a filter lists every match
    const page = recentPage(g.recent, recentShown.get(g.id), query);
    const shown = page.rows.length;
    const setShown = (/** @type {number} */ n) => { if (n > RECENT_PAGE) recentShown.set(g.id, n); else recentShown.delete(g.id); refresh(); };
    const pager = (/** @type {string} */ text, /** @type {() => void} */ go) => el('div', { class: 'st-sub st-closed-head st-more', role: 'button', tabindex: '0', onclick: go,
      onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } },
    el('span', { class: 'st-head-chev', 'aria-hidden': 'true' }, icon('chevron', 12)), text);
    return [head, ...page.rows.map((/** @type {any} */ r) => recentRow(g, r)),
      ...(page.rest ? [pager(t('studio.showMore', { n: String(page.rest) }), () => setShown(shown + RECENT_PAGE))] : []),
      ...(page.canLess ? [pager(t('studio.showLess'), () => setShown(RECENT_PAGE))] : [])];
  }
  const closedAll = new Set();   // projects whose closed list the person expanded with "+K more"
  const closedSessions = (/** @type {any} */ g) => (Array.isArray(g.closed) ? g.closed : []);
  function closedBlock(/** @type {any} */ g) {
    const list = closedSessions(g);
    const wk = closedWorkers(g);
    const open = closedOpen.has(g.id);
    const head = el('div', { class: 'st-sub st-closed-head', role: 'button', tabindex: '0', 'aria-expanded': String(open),
      onclick: () => { if (open) closedOpen.delete(g.id); else closedOpen.add(g.id); try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closedOpen])); } catch { /* storage off */ } refresh(); } },
    el('span', { class: 'st-head-chev', 'aria-hidden': 'true' }, icon('chevron', 12)), `${t('studio.closedSessions')} (${list.length + wk.length})`);
    const items = [...list.map((/** @type {any} */ r) => recentRow(g, r)), ...wk.map((d) => workerRow(g, d))];
    const all = closedAll.has(g.id);
    const more = all ? 0 : items.length - CLOSED_SHOW;
    // "+K more" expands the whole list in place
    const moreRow = el('div', { class: 'st-row st-session st-recent st-more', role: 'button', tabindex: '0', onclick: () => { closedAll.add(g.id); refresh(); },
      onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); /** @type {HTMLElement} */ (e.currentTarget).click(); } } },
    el('span', { class: 'st-title' }, t('studio.closedMore', { n: more })));
    return [head, ...(open ? [...(all ? items : items.slice(0, CLOSED_SHOW)), ...(more > 0 ? [moreRow] : [])] : [])];
  }
  // v3.209 today's ended workers of a project (the persisted today log), listed in the same collapsed group
  /** @type {any[]} */
  let todayDeliveries = [];
  let todayLoadedAt = 0;
  /** the same project key the server matches deliveries by (sessions.js slugOf) */
  const slugOf = (/** @type {any} */ n) => String(n ?? '').replace(/[^\w.-]/g, '_');
  const CLOSED_SHOW = 50;   // ended rows listed in the expanded group; the rest is a "+K more" line
  const closedWorkers = (/** @type {any} */ g) => todayDeliveries.filter((d) => slugOf(d.project) === slugOf(g.name));
  async function loadToday() {
    if (!api.office?.today || Date.now() - todayLoadedAt < 15000) return;
    todayLoadedAt = Date.now();
    const r = await api.office.today().catch(() => null);
    const next = Array.isArray(r?.deliveries) ? r.deliveries : [];
    if (JSON.stringify(next.map((d) => d.id + d.doneAt)) !== JSON.stringify(todayDeliveries.map((d) => d.id + d.doneAt))) { todayDeliveries = next; draw(); }
  }
  const wview = api.studio?.workerRead ? mountWorkerView({ api, t, onChange: () => draw() }) : null;
  /** A worker row: the worker's own transcript, read-only; the parent session opens instead when its file is missing. */
  async function openWorker(/** @type {any} */ g, /** @type {any} */ d, /** @type {string} */ label) {
    if (wview && d.id) {
      const probe = await api.studio.workerRead(g.id, d.sessionId, String(d.id), null).catch(() => null);
      // the worker's file, or (agent: false) the parent session's transcript with a hint: both read-only, never a live tab
      if (probe && !probe.gone) { picked = g.id; starting = false; teamPage.close(); rview?.close(); wview.open({ projectId: g.id, sessionId: d.sessionId, agentId: String(d.id), label, parent: probe.agent === false }); draw(); return; }
    }
    open(g.id, { sessionId: d.sessionId });
  }
  function workerRow(/** @type {any} */ g, /** @type {any} */ d) {
    const label = String(d.description || '').replace(/\s+/g, ' ').trim() || d.type || t('studio.untitled');
    const ok = d.isOk !== false;
    return el('div', { class: `st-row st-session st-recent st-worker${wview?.isOpenAgent(g.id, String(d.id)) ? ' active' : ''}`, title: `${label}\n${new Date(d.doneAt).toLocaleString()}`, ...(d.sessionId ? { onclick: () => openWorker(g, d, label) } : {}) },
      el('span', { class: ok ? 'st-check' : 'st-worker-failed', role: 'img', 'aria-label': t(ok ? 'studio.workerDone' : 'studio.workerFailed') }, ok ? icon('check', 11) : '!'),
      el('span', { class: 'st-title' }, label), el('span', { class: 'st-time' }, rel(d.doneAt)));
  }
  /** Pinned sessions (state.sessionPins): rows in the Pinned section, after the pinned projects; the session also stays in its project. */
  function pinnedSessionRows() {
    return pinnedRows(view.sessionPins, view.projects, { query, untitled: t('studio.untitled') }).map((p) => {
      const key = `pin:${p.pin.sessionId}`;
      const active = p.running && Boolean(p.ptyId) && hooks.activePty() === p.ptyId && !rview?.active() && !wview?.active();
      return el('div', { class: `st-row st-session st-pinned${active ? ' active' : ''}`, title: [p.title, p.projectName].filter(Boolean).join(' · '),
        onclick: () => { if (renaming?.key !== key) open(p.projectId, p.ref).then((ok) => { if (!ok) toast(t('studio.pinGone')); }); },
        oncontextmenu: (/** @type {MouseEvent} */ e) => sessionMenu(e, key, p.title, p.pin.sessionId, p.ptyId, p.projectId) },
      el('span', { class: 'st-pin-mark', 'aria-hidden': 'true' }, icon('pin', 12)),
      titleEl(key, p.title, p.pin.sessionId, p.ptyId),
      p.projectName ? el('span', { class: 'st-acct' }, p.projectName) : null,
      p.at ? el('span', { class: 'st-time' }, rel(p.at)) : null);
    });
  }
  function recentRow(/** @type {any} */ g, /** @type {any} */ r) {
    const key = `rec:${r.sessionId}`;
    return el('div', { class: 'st-row st-session st-recent', title: `${r.title || ''}\n${new Date(r.at).toLocaleString()}`.trim(), onclick: () => { if (renaming?.key !== key) open(g.id, { sessionId: r.sessionId }); },
      oncontextmenu: (/** @type {MouseEvent} */ e) => sessionMenu(e, key, r.title || '', r.sessionId, '', g.id) },
      titleBlock(titleEl(key, displayTitle(r.title, t('studio.pastedText')) || t('studio.untitled'), r.sessionId, ''), r), r.at ? el('span', { class: 'st-time' }, rel(r.at)) : null);
  }
  /** v3.150 One flat project row: caret, name (wraps), small account tag, state, session count, hover "+". Sessions only while expanded. */
  function groupEl(/** @type {any} */ g, /** @type {boolean} */ tags, /** @type {string} */ color = '') {
    const v = projectRowView(g, { closed, query, closedCount: closedSessions(g).length + closedWorkers(g).length });
    const toggle = () => { if (closed.has(g.id)) closed.delete(g.id); else closed.add(g.id); saveClosed(); draw(); };
    const hs = projectHeadState(v, g);
    const stateText = hs === 'needs' || hs === 'needs-child' ? (v.waitingCount > 1 ? t('studio.waitingCount', { n: String(v.waitingCount) }) : t('studio.waitingShort')) : hs === 'working' ? t('studio.working') : hs === 'done' ? t('studio.doneUnseen') : '';
    const sub = [tags && g.account ? g.account : '', v.count && !v.expanded ? t('studio.sessionsSub', { n: String(v.count) }) : ''].filter(Boolean).join(' · ');
    const head = el('div', { class: `st-group-head st-proj${g.active && !rview?.active() && !wview?.active() ? ' active' : ''}${g.current ? ' current' : ''}${hs === 'needs' ? ' st-needs' : ''}${hs === 'needs' && fadeNow.has(g.id) ? ' st-needs-new' : ''}${hs === 'needs-child' ? ' st-needs-child' : ''}${hs === 'done' ? ' st-done' : ''}`, title: g.name,
      ...(stateText ? { 'aria-label': rowAria(g.name, stateText) } : {}) },
      v.expandable
        ? el('button', { class: 'st-caret', 'aria-expanded': String(v.expanded), title: g.name, onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); toggle(); } }, icon('chevron', 12))
        : el('span', { class: 'st-caret-gap', 'aria-hidden': 'true' }),
      el('span', { class: 'st-proj-text', onclick: () => { picked = g.id; const target = projectClickTarget(g); if (target) { open(g.id, target); return; } hooks.selectProject(g.id); refresh(); } },
        renamingProject === g.id ? projectNameBox(g) : el('span', { class: 'st-project' }, g.name),
        g.unpushed ? el('span', { class: 'st-badge st-unpushed', title: t('sidebar.unpushedTitle', { n: g.unpushed > 999 ? '999+' : String(g.unpushed) }) }, t('sidebar.unpushed', { n: g.unpushed > 999 ? '999+' : String(g.unpushed) })) : null,
        sub ? el('span', { class: 'st-acct', title: g.account ? `${t('studio.account')}: ${g.account}` : t('studio.sessionCount', { n: String(v.count) }) }, sub) : null),
      hs === 'done' ? el('span', { class: 'st-check', role: 'img', 'aria-label': t('studio.doneUnseen'), title: t('studio.doneUnseen') }, icon('check', 12)) : null,
      hs === 'working' ? el('span', { class: 'st-spin', role: 'img', 'aria-label': t('studio.working') }) : null,
      hs === 'needs' ? needsLabel(stateText, t('studio.waiting')) : null,
      hs === 'needs-child' && v.expanded ? needsLabel(t('studio.waitingCount', { n: String(v.waitingCount) }), t('studio.waiting')) : null,
      ...(() => {
        const main = (g.sessions || []).find((/** @type {any} */ s) => s.ptyId === g.id);
        if (!(g.engine === 'claude' && api.projects?.sleepNow && (main?.isRunning || main?.isAsleep))) return [];
        const wake = Boolean(main?.isAsleep);
        return [rowIconBtn(icon(wake ? 'play' : 'moon', 13), wake ? t('studio.wakeNow') : t('studio.sleepNow'), () => sleepNow(g.id, wake ? 'wake' : 'sleep'))];
      })(),
      ...stopAllBtn(g),
      el('button', { class: 'st-add', title: `${t('studio.newSession')} · ${g.name}`, 'aria-label': `${t('studio.newSession')} · ${g.name}`, onclick: () => newSession({ projectId: g.id }) }, icon('plus', 14)));
    const kids = !v.expanded ? [] : [
      ...(() => { const names = sessionNames(g.running, t('studio.untitled'), t('studio.pastedText')); return g.running.map((/** @type {any} */ s, /** @type {number} */ i) => sessionRow(g, s, i, names[i])); })(),
      ...(g.recent.length ? recentBlock(g) : []),
      ...(closedSessions(g).length || closedWorkers(g).length ? closedBlock(g) : []),
    ];
    return el('div', { class: `st-group${g.current ? ' current' : ''}${color ? ' st-in-grp' : ''}`, ...(color ? { style: `--grp: ${groupCss(color)}` } : {}) }, ...(color ? [el('span', { class: 'st-grp-rail', 'aria-hidden': 'true' })] : []), head,
      ...(() => {
        const o = ownerOf(g, remoteLink);
        return o ? [el('div', { class: 'st-sub st-handoff-badge', title: t('devices.handedOffTitle') }, o.unknown ? t('main.handoffUnknown', { device: o.deviceName }) : t('studio.handedOffTo', { device: o.deviceName }))] : [];
      })(),
      ...(g.staffOwner ? [] : [el('div', { class: 'st-sub st-proj-meta' },
        el('span', { class: 'st-engine', title: t('sidebar.engineTitle') }, t(engineLabelKey(g))),
        el('button', { class: 'st-cost', type: 'button', hidden: !costChipVisible(g, budgetBriefs), title: costTip(budgetBriefs.get(g.id)), onclick: () => hooks.showPanel('#usage-panel') }, costText(budgetBriefs.get(g.id))),
        el('button', { class: 'st-gear st-proj-gear', type: 'button', title: t('sidebar.projectSettingsTitle'), 'aria-label': t('sidebar.projectSettings'), onclick: () => openSettings('projects', g.id) }, icon('gear', 13)))]),
      ...(g.dirMissing && !g.staffOwner && hooks.changeFolder ? [el('button', { class: 'st-folder-missing', title: g.dir || '', onclick: () => { void changeFolder(g.id); } }, t('sidebar.folderMissing'))] : []),
      budgetBar(g.id), ...kids);
  }

  // ---- v3.153 paired machines' projects as rows of the Projects list: same row shape, a small machine tag, dimmed while
  // that machine is offline. Only what the device link allows: session view, command box, start/wake/sleep/stop/restart ----
  const rview = api.link?.sessOpen ? mountRemoteView({ api, t, inline: true, onChange: () => draw() }) : null;
  // the HQ board asks for a remote session to open in this chat instead of its popup (the board is left first)
  if (rview) window.addEventListener(OPEN_REMOTE_EVENT, (/** @type {any} */ e) => {
    if (!acceptOpenRemote(e.detail, on)) return;   // classic layout: the board's popup fallback runs
    const a = e.detail.args;
    e.detail.handled = true;
    document.body.classList.remove('studio-board');
    wview?.close();
    rview.open(a);
    draw();
  });
  const remoteOpen = /** @type {Set<string>} */ (new Set());   // expanded remote rows (this window)
  const remoteBusy = /** @type {Set<string>} */ (new Set());
  let remoteLink = /** @type {any} */ (null);
  /** The one compact icon button of a project row (local and remote): tooltip and aria-label from `label`. */
  function rowIconBtn(/** @type {Element} */ svg, /** @type {string} */ label, /** @type {() => void} */ run, /** @type {boolean} */ busy = false) {
    return el('button', { type: 'button', class: 'st-add st-rowact', title: label, 'aria-label': label, disabled: busy ? 'disabled' : false,
      onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); run(); } }, svg);
  }
  // v3.182 a session a peer lists under its project: the same row look as a local session; a click opens that session
  function remoteSessionRow(/** @type {any} */ g, /** @type {any} */ s, /** @type {boolean} */ viewable) {
    const rs = sessionRowState(s);
    const stateText = rs === 'needs' ? t('studio.waitingShort') : rs === 'working' ? t('studio.working') : '';
    const name = displayTitle(s.title, t('studio.pastedText')) || t('studio.untitled');
    return el('button', { type: 'button', class: `st-row st-session${rview?.isOpenSession(g.key, s.remoteSid) ? ' active' : ''}${rs === 'needs' ? ' st-needs' : ''}${g.dim ? ' st-dim' : ''}`, title: name, ...(stateText ? { 'aria-label': rowAria(name, stateText) } : {}),
      onclick: () => { const args = remoteOpenArgs(g, s.remoteSid); if (viewable && rview && args) { wview?.close(); rview.open(args); draw(); } } },
      rs === 'working' ? el('span', { class: 'st-spin', role: 'img', 'aria-label': stateText }) : null,
      el('span', { class: 'st-title' }, name),
      rs === 'needs' ? needsLabel(stateText, t('studio.waiting')) : null);
  }
  function remoteEl(/** @type {any} */ g, /** @type {string} */ color = '') {
    const open = remoteOpen.has(g.key) || Boolean(query);
    const rst = remoteState(g);
    const rText = rst === 'needs' ? t('studio.waitingShort') : rst === 'working' ? t('studio.working') : rst === 'asleep' ? t('studio.asleep') : '';
    // v3.158 a click selects the row: its session opens in the main chat (like a local session); the caret only expands
    const viewable = g.canView || g.dim;   // an offline machine opens too: last known content, read-only
    const select = () => {
      remoteOpen.add(g.key);
      const args = remoteOpenArgs(g);
      if (viewable && rview && args) { wview?.close(); rview.open(args); }
      draw();
    };
    if (rview?.isOpen(g.key) && rview.sync({ key: g.key, online: g.online, canSend: g.canSend, status: g.status || 'idle' })) setTimeout(select, 0);   // the machine came back: reopen live
    const toggle = () => { if (remoteOpen.has(g.key)) remoteOpen.delete(g.key); else remoteOpen.add(g.key); draw(); };
    const head = el('div', { class: `st-group-head st-proj st-remote${rview?.isOpen(g.key) ? ' current active' : ''}${g.dim ? ' st-dim' : ''}${rst === 'needs' ? ' st-needs' : ''}${rst === 'needs' && fadeNow.has(`r:${g.key}`) ? ' st-needs-new' : ''}`, ...(rText ? { 'aria-label': rowAria(g.name, rText) } : {}), title: g.dim ? `${g.name} · ${t('studio.remote.offline', { machine: g.machine })}` : `${g.name} · ${t('studio.remote.runsOn', { machine: g.machine })}` },
      el('button', { class: 'st-caret', 'aria-expanded': String(open), title: g.name, onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); toggle(); } }, icon('chevron', 12)),
      el('span', { class: 'st-proj-text', onclick: select },
        el('span', { class: 'st-project' }, g.name),
        el('span', { class: 'st-acct st-mach', title: t('studio.remote.runsOn', { machine: g.machine }) }, [machineTag(g), g.account].filter(Boolean).join(' · '))),
      rst === 'needs' ? needsLabel(rText, t('studio.waiting')) : rst === 'working' ? el('span', { class: 'st-spin', role: 'img', 'aria-label': rText }) : rst === 'asleep' ? el('span', { class: 'st-moon', role: 'img', 'aria-label': rText, title: rText }, icon('moon', 11)) : null,
      ...rowOpButtons(g).map((b) => rowIconBtn(icon(b.icon, 13), t(b.key), () => {
        if (remoteBusy.has(g.key)) return;
        remoteBusy.add(g.key); draw();
        Promise.resolve(api.hq.remoteOp(g.key, b.op)).catch(() => {}).finally(() => { remoteBusy.delete(g.key); refresh(); });
      }, remoteBusy.has(g.key))));
    const kids = [];
    if (open) {
      for (const s of g.running) kids.push(remoteSessionRow(g, s, viewable));
      if (g.dim) kids.push(el('div', { class: 'st-sub' }, t('studio.remote.offline', { machine: g.machine })));
      if (!g.dim && g.engine && g.engine !== 'claude') kids.push(el('div', { class: 'st-sub' }, t('devices.claudeOnly')));
      for (const o of (remoteLink?.outgoing || []).filter((/** @type {any} */ o) => o.pub === g.pub && o.project === g.projectId).slice(0, 2)) {
        kids.push(el('div', { class: `st-sub cmd-${o.status}` }, `${o.firstLine} — ${o.status === 'rejected' ? t('devices.cmd.rejected', { reason: t(`devices.reason.${o.reason}`) }) : t(`devices.cmd.${o.status}`)}`));
      }
    }
    head.dataset.remoteKey = g.key;
    if (!query && api.projects?.setRemoteGroup) {   // drag onto a group header to join it (no reordering of remote rows)
      head.draggable = true;
      head.addEventListener('dragstart', (e) => { dragRemoteKey = g.key; if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', g.key); } });
      head.addEventListener('dragend', endDrag);
    }
    head.addEventListener('contextmenu', (e) => { e.preventDefault(); remoteMenu(g, e.clientX, e.clientY); });
    head.addEventListener('keydown', (e) => {   // Shift+F10 / the ContextMenu key on the head or its caret
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); const r = head.getBoundingClientRect(); remoteMenu(g, r.left, r.bottom, true); }
    });
    return el('div', { class: `st-group st-remote-group${g.dim ? ' st-dim' : ''}${color ? ' st-in-grp' : ''}`, ...(color ? { style: `--grp: ${groupCss(color)}` } : {}) },
      ...(color ? [el('span', { class: 'st-grp-rail', 'aria-hidden': 'true' })] : []), head, ...kids);
  }

  // v3.133 the project groups' thin budget meter (main's tokens:brief, about once a minute)
  /** @type {Map<string, any>} */
  let budgetBriefs = new Map();
  api.tokens?.onBrief?.((/** @type {any} */ list) => { budgetBriefs = new Map((Array.isArray(list) ? list : []).filter((b) => b && b.id).map((b) => [b.id, b])); draw(); });
  Promise.resolve(api.tokens?.brief?.()).then((/** @type {any} */ list) => { if (Array.isArray(list)) { budgetBriefs = new Map(list.filter((b) => b && b.id).map((b) => [b.id, b])); draw(); } }).catch(() => {});
  function budgetBar(/** @type {string} */ id) {
    const v = meterView(budgetBriefs.get(id));
    if (!v) return null;
    return el('div', { class: `st-budget ${v.level}`, title: t('sidebar.budgetMeter', { pct: v.pct, used: amountText(v.used, v.unit), limit: amountText(v.limit, v.unit), period: t(`sidebar.budget_${v.period}`) }) },
      el('i', { style: `width:${v.width}%` }));
  }
  // ---- v3.142 project order and groups: the Office's own data (state.projects order, Project.group), changed through
  // projects:move / projects:renameGroup; the headings collapse with the Office's `ao.closedGroups` ----
  let revealedFor = '';   // the current project the list last made visible
  let revealRequest = '';  // set by main's notification click
  let revealScroll = '';  // a project row to scroll into view after the next draw
  api.projects?.onReveal?.((/** @type {string} */ id) => { if (typeof id === 'string' && id) { revealRequest = id; draw(); } });
  const closedSect = (() => { try { return new Set(JSON.parse(localStorage.getItem('ao.closedGroups') || '[]')); } catch { return new Set(); } })();
  const saveClosedSect = () => { try { localStorage.setItem('ao.closedGroups', JSON.stringify([...closedSect])); } catch { /* storage off */ } };
  let dragId = '';   // the local project being dragged
  let dragRemoteKey = '';   // the remote project (machine:project key) being dragged; never set together with dragId
  let renamingProject = '';
  /** @type {{ draft?: string, start?: number, end?: number }} */
  let projectDraft = {};   // the open project name box's text and caret, kept across sidebar redraws   // v3.200 the project whose name box is open (right-click → Rename)
  function projectNameBox(/** @type {any} */ g) {
    let done = false;
    const finish = (/** @type {boolean} */ ok) => {
      if (done) return;
      done = true;
      renamingProject = '';
      projectDraft = {};
      const v = input.value.trim();
      if (ok && v && v !== g.name) Promise.resolve(api.projects?.rename?.(g.id, v)).catch(() => {}).finally(() => refresh()); else draw();
    };
    const input = /** @type {HTMLInputElement} */ (el('input', {
      class: 'st-group-input', value: g.name, maxlength: '80', 'aria-label': t('studio.renameProject'),
      onclick: (/** @type {Event} */ e) => e.stopPropagation(),
    }));
    guardNameInput(input, { finish, state: projectDraft });
    return input;
  }
  /** @type {{ name?: string, fresh?: boolean, projectId?: string, remoteKey?: string, byKey?: boolean, draft?: string, start?: number, end?: number } | null} */
  let editing = null;   // a group heading being renamed, or the "new group" box
  const ordered = () => (view.projects || []).map((/** @type {any} */ p) => ({ id: p.id, group: p.group || '' }));
  async function applyMove(/** @type {string} */ id, /** @type {any} */ to, /** @type {boolean} */ byKey = false) {
    const plan = planMove(ordered(), id, to);
    if (plan) { await api.projects?.move?.(id, plan.order, plan.group); await refresh(); if (byKey) focusProjectHead(id); }
  }
  const clearMarks = () => lists.querySelectorAll('.st-drop-before, .st-drop-after, .st-drop-into').forEach((e) => e.classList.remove('st-drop-before', 'st-drop-after', 'st-drop-into'));
  const endDrag = () => { dragId = ''; dragRemoteKey = ''; clearMarks(); draw(); };
  /** Opens the project menu from a card's head (right click, Shift+F10 / the ContextMenu key); the Pinned rows need it too, or they cannot be unpinned. */
  function withMenu(/** @type {HTMLElement} */ node, /** @type {any} */ g) {
    const head = /** @type {HTMLElement | null} */ (node.querySelector('.st-group-head'));
    if (!head) return node;
    head.dataset.projectId = g.id;
    head.addEventListener('contextmenu', (e) => { e.preventDefault(); projectMenu(g, e.clientX, e.clientY); });
    head.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); const r = head.getBoundingClientRect(); projectMenu(g, r.left, r.bottom, true); }
    });
    return node;
  }
  /** Makes a project's card draggable by its head; a drop on the card puts the dragged project before / after it. */
  function withDrag(/** @type {HTMLElement} */ node, /** @type {any} */ g) {
    const head = /** @type {HTMLElement | null} */ (node.querySelector('.st-group-head'));
    if (!head) return node;
    withMenu(node, g);
    if (query) return node;
    head.draggable = true;
    head.addEventListener('dragstart', (e) => { dragId = g.id; if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', g.id); } });
    head.addEventListener('dragend', endDrag);
    node.addEventListener('dragover', (e) => {
      if (!dragId || dragId === g.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const r = head.getBoundingClientRect();
      clearMarks();
      node.classList.add(dropSide(e.clientY, r.top, r.height) === 'before' ? 'st-drop-before' : 'st-drop-after');
    });
    node.addEventListener('drop', (e) => {
      if (!dragId || dragId === g.id) return;
      e.preventDefault();
      const r = head.getBoundingClientRect();
      const id = dragId;
      const side = dropSide(e.clientY, r.top, r.height);
      dragId = '';
      clearMarks();
      applyMove(id, side === 'before' ? { beforeId: g.id } : { afterId: g.id });
    });
    return node;
  }
  /** A project's right-click menu: Rename, Move to group and Change account (both flyouts), Sleep / Wake. */
  const attrEsc = (/** @type {string} */ v) => String(v).replace(/["\\]/g, '\\$&');
  /** Puts the keyboard focus back on a project head's caret (or the head) after the list was redrawn. */
  function focusProjectHead(/** @type {string} */ id) {
    const head = lists.querySelector(`[data-project-id="${attrEsc(id)}"]`);
    /** @type {HTMLElement | null} */ (head?.querySelector('.st-caret') || head)?.focus?.();
  }
  /** Same for a group heading's caret. */
  function focusGroupCaret(/** @type {string} */ name) {
    /** @type {HTMLElement | null} */ (lists.querySelector(`[data-group="${attrEsc(name)}"] .st-caret`))?.focus();
  }
  /** v3.183 every group name in the list: local projects' and remote projects' (a group may hold only remote ones). */
  const allGroupNames = () => studioSections([...ordered(), ...remoteGroups(view.remotes)]).map((x2) => x2.name).filter(Boolean);
  /** Focus returns to the remote row's caret (the head div itself is not focusable). */
  function focusRemoteHead(/** @type {string} */ key) {
    /** @type {HTMLElement | null} */ (lists.querySelector(`[data-remote-key="${attrEsc(key)}"] .st-caret`))?.focus?.();
  }
  /** Puts a remote project (by its machine:project key) into a group ('' = none). */
  async function setRemoteGroup(/** @type {string} */ key, /** @type {string} */ group, /** @type {boolean} */ byKey = false) {
    await api.projects?.setRemoteGroup?.(key, group);
    await refresh();
    if (byKey) focusRemoteHead(key);
  }
  /** A remote project row's right-click / keyboard menu: Move to group (existing groups, a new one, ungroup). */
  function remoteMenu(/** @type {any} */ g, /** @type {number} */ x, /** @type {number} */ y, /** @type {boolean} */ byKey = false) {
    if (!api.projects?.setRemoteGroup) return;
    const groupItems = [
      ...allGroupNames().map((n) => ({ label: n, checked: n === g.group, onSelect: () => { if (n !== g.group) setRemoteGroup(g.key, n, true); } })),
      { label: t('studio.newGroup'), onSelect: () => { editing = { fresh: true, remoteKey: g.key, byKey }; draw(); } },
      ...(g.group ? [{ label: t('studio.removeFromGroup', { group: g.group }), onSelect: () => setRemoteGroup(g.key, '', true) }] : []),
    ];
    openMenu({
      x, y, focusFirst: byKey,
      onClose: () => { if (byKey) focusRemoteHead(g.key); },
      items: [{ label: t('studio.moveToGroup'), submenu: groupItems }],
    });
  }
  function projectMenu(/** @type {any} */ g, /** @type {number} */ x, /** @type {number} */ y, /** @type {boolean} */ byKey = false) {
    const names = allGroupNames();
    const isPinned = (view.pinned || []).includes(g.id);
    // v3.171 change account (the header picker's path: setProjectAccount) and Sleep / Wake (projects:sleepNow)
    const choices = accountChoices(hooks.accounts?.() || [], g.account || '');
    const accountItems = pickerUseful(choices)
      ? choices.map((c) => ({
        label: c.label + (c.signedOut ? ` (${t('studio.accountSignedOut')})` : ''), checked: Boolean(c.current),
        onSelect: () => { if (c.current) return; const id = accountToSet(choices, c.id, Boolean(g.home)); if (id) hooks.setProjectAccount?.(g.id, id); },
      })) : [];
    const main = (g.sessions || []).find((/** @type {any} */ s) => s.ptyId === g.id);
    const canSleep = g.engine === 'claude' && Boolean(api.projects?.sleepNow) && Boolean(main?.isRunning || main?.isAsleep);
    const groupItems = [
      ...names.map((n) => ({ label: n, checked: n === g.group, onSelect: () => { if (n !== g.group) applyMove(g.id, { group: n }, true); } })),
      { label: t('studio.newGroup'), onSelect: () => { editing = { fresh: true, projectId: g.id, byKey }; draw(); } },
      ...(g.group ? [{ label: t('studio.removeFromGroup', { group: g.group }), onSelect: () => applyMove(g.id, { group: '' }, true) }] : []),
    ];
    const ho = handoffMenuModel(g, remoteLink);
    const handoffItems = !ho ? [] : ho.kind === 'unknown'
      ? [{ label: t('main.handoffUnknown', { device: ho.device }), submenu: [
        { label: t('main.handoffAskAgain'), disabled: !ho.online, onSelect: () => { void api.link?.handoffAsk?.(ho.dir); } },
        { label: t('main.handoffKeepHere'), onSelect: () => { void api.link?.handoffKeep?.(ho.dir); } },
      ] }]
      : api.link?.handOff ? [{ label: t('main.handoffTo'), disabled: !ho.claude, title: ho.claude ? '' : t('main.handoffClaudeOnly'),
        submenu: ho.devices.map((d) => ({ label: d.name, disabled: !ho.claude || !d.online, onSelect: () => { void api.link.handOff(g.id, d.id); } })) }] : [];
    openMenu({
      x, y, focusFirst: byKey, onClose: () => { if (byKey) focusProjectHead(g.id); },
      items: [
        { label: t('studio.renameProject'), onSelect: () => { renamingProject = g.id; projectDraft = {}; draw(); } },
        { label: isPinned ? t('studio.unpin') : t('studio.pin'), onSelect: () => { Promise.resolve(api.projects?.setPinned?.(g.id, !isPinned)).then((/** @type {any} */ r) => { if (r && r.ok === false) throw new Error('refused'); }).catch(() => toast(t('studio.pinFailed'))).then(refresh).then(() => focusProjectHead(g.id)); } },
        { label: t('studio.moveToGroup'), submenu: groupItems },
        ...(hooks.changeFolder && !g.staffOwner ? [{ label: t('sidebar.changeFolder'), onSelect: () => { void changeFolder(g.id); } }] : []),
        ...(accountItems.length ? [{ label: t('studio.changeAccount'), submenu: accountItems }] : []),
        ...(canSleep ? [{ label: main?.isAsleep ? t('studio.wakeNow') : t('studio.sleepNow'), onSelect: () => sleepNow(g.id, main?.isAsleep ? 'wake' : 'sleep') }] : []),
        ...(api.projects?.openFolder && g.dir && !g.dirMissing ? [{ label: t('main.showInFinder'), onSelect: () => { void api.projects?.openFolder?.(g.id); } }] : []),
        ...(api.projects?.exportSession && g.engine === 'claude' ? [{ label: t('main.moveSession'), onSelect: () => { void api.projects?.exportSession?.(g.id); } }] : []),
        ...handoffItems,
        ...(api.projects?.importSession ? [{ label: t('main.openSessionFile'), onSelect: () => { void api.projects?.importSession?.(); } }] : []),
        ...(hooks.removeProject && canRemoveRow(g) ? [{ label: t('studio.removeProject'), onSelect: () => { Promise.resolve(hooks.removeProject?.(g.id)).finally(() => { void refresh(); focusProjectHead(g.id); }); } }] : []),
      ],
    });
  }
  /** Change a project's folder through the app's shared relink flow (picker, errors), then redraw. */
  async function changeFolder(/** @type {string} */ id) {
    try { await hooks.changeFolder?.(id); } finally { void refresh(); }
  }
  async function sleepNow(/** @type {string} */ id, /** @type {'sleep'|'wake'} */ op) {
    const rowIds = () => [...lists.querySelectorAll('[data-project-id]')].map((e) => /** @type {HTMLElement} */ (e).dataset.projectId || '');
    const before = rowIds();
    const r = await api.projects.sleepNow(id, op).catch(() => null);
    if (r && r.ok === false) {
      const why = t(`studio.sleepWhy_${r.reason}`);
      const note = el('div', { class: 'st-ctx st-sleep-note', role: 'status', style: 'left:16px;bottom:16px;top:auto;padding:8px 12px' }, t('studio.sleepRefused', { reason: why }));
      document.body.append(note);
      setTimeout(() => note.remove(), 4000);
    }
    await refresh();
    const next = focusTargetId(before, id, rowIds());   // the row (or its neighbour) keeps keyboard focus
    if (next && (document.activeElement === document.body || lists.contains(document.activeElement))) focusProjectHead(next);
  }
  function nameInput(/** @type {string} */ value, /** @type {string} */ placeholder, /** @type {(v: string) => void} */ commit) {
    let done = false;
    const finish = (/** @type {boolean} */ ok) => { if (done) return; done = true; editing = null; const v = groupNameOf(input.value); draw(); if (ok && v) commit(v); };
    const input = /** @type {HTMLInputElement} */ (el('input', {
      class: 'st-group-input', value, placeholder, maxlength: String(GROUP_MAX),
      onclick: (/** @type {Event} */ e) => e.stopPropagation(),
    }));
    guardNameInput(input, { finish, state: editing || undefined });
    return input;
  }
  /** v3.182 A group's right-click menu: rename, color (flyout of swatches or none), ungroup, via the shared openMenu. */
  function groupMenu(/** @type {{ name: string, color: string }} */ sec, /** @type {number} */ x, /** @type {number} */ y, /** @type {HTMLElement | null} */ back) {
    const cur = sec.color || '';
    openMenu({
      x, y, focusFirst: Boolean(back), onClose: () => back?.focus(),
      items: [
        { label: t('studio.groupRename'), onSelect: () => { editing = { name: sec.name }; draw(); } },
        { label: t('studio.groupMenuColor'), submenu: [
          ...GROUP_COLORS.map((id) => ({ label: t(`studio.groupColor_${id}`), swatch: `var(--grp-${id})`, checked: cur === id, onSelect: () => { api.projects?.setGroupColor?.(sec.name, id)?.then?.(refresh)?.then?.(() => focusGroupCaret(sec.name)); } })),
          { label: t('studio.groupColorCustom'), picker: { value: cur.startsWith('#') ? cur : '#4f8cff', onPick: (hex) => { api.projects?.setGroupColor?.(sec.name, hex)?.then?.(refresh)?.then?.(() => focusGroupCaret(sec.name)); } } },
          { label: t('studio.groupColorNone'), swatch: 'none', checked: !cur, onSelect: () => { api.projects?.setGroupColor?.(sec.name, '')?.then?.(refresh)?.then?.(() => focusGroupCaret(sec.name)); } },
        ] },
        { label: t('studio.ungroup'), onSelect: () => { closedSect.delete(sec.name); api.projects?.renameGroup?.(sec.name, '')?.then?.(refresh); } },
      ],
    });
  }
  /** A collapsed group's roll-up of its hidden projects: waiting > done > working, with its own count (not the project count). */
  function rollupBadge(/** @type {{ name: string, items: any[] }} */ sec) {
    const r = groupRollup(sec.items);
    if (!r.state) return null;
    const label = t(`studio.rollup_${r.state}`, { n: String(r.count) });
    const lines = r.projects.map((p) => `${p.name} \u2014 ${t(`studio.rollupState_${p.state}`)}`);
    return el('span', { class: `st-rollup st-rollup-${r.state}`, role: 'img', 'aria-label': `${label}: ${r.projects.map((p) => p.name).join(', ')}`, title: `${label}\n${lines.join('\n')}` },
      r.state === 'working' ? el('span', { class: 'st-spin', 'aria-hidden': 'true' }) : r.state === 'done' ? icon('check', 10) : null, el('span', { class: 'st-rollup-n' }, String(r.count)));
  }
  /** A group heading: collapse, rename (double click), color + ungroup (right click); a project dropped on it goes to the end of the group. */
  function sectionHead(/** @type {{ name: string, items: any[], color: string, total?: number }} */ sec) {
    const count = sec.total ?? sec.items.length;
    const shut = !query && Boolean(sec.name) && closedSect.has(sec.name);
    const colorName = sec.color ? (GROUP_COLORS.includes(sec.color) ? t(`studio.groupColor_${sec.color}`) : sec.color) : '';
    const caret = sec.name ? el('button', { class: 'st-caret', 'aria-expanded': String(!shut), 'aria-haspopup': 'menu',
      'aria-label': t('studio.groupHeadAria', { name: sec.name, n: String(count), color: colorName ? t('studio.groupHeadColor', { color: colorName }) : '' }),
      title: t('sidebar.groupToggle'), onclick: () => { if (closedSect.has(sec.name)) closedSect.delete(sec.name); else closedSect.add(sec.name); saveClosedSect(); draw(); } }, icon('chevron', 12)) : null;
    const head = el('div', { class: 'st-sect-head', 'data-group': sec.name, ...(sec.color ? { style: `--grp: ${groupCss(sec.color)}` } : {}) },
      caret,
      sec.color ? el('span', { class: 'st-grp-tag', 'aria-hidden': 'true' }) : null,
      editing && editing.name === sec.name && sec.name
        ? nameInput(sec.name, sec.name, (v) => { if (closedSect.delete(sec.name)) { closedSect.add(v); saveClosedSect(); } api.projects?.renameGroup?.(sec.name, v)?.then?.(refresh); })
        : el('span', { class: 'st-sect-name', title: sec.name ? t('studio.renameGroup') : '', ondblclick: () => { if (sec.name) { editing = { name: sec.name }; draw(); } } }, sec.name || t('studio.ungrouped')),
      count ? el('span', { class: 'st-sect-count', ...(sec.name ? { title: t('studio.groupCountTitle', { n: String(count) }) } : {}) }, String(count)) : null,
      shut ? rollupBadge(sec) : null,
      sec.name ? el('button', { class: 'st-add st-ungroup', title: t('studio.ungroup'), onclick: () => { closedSect.delete(sec.name); api.projects?.renameGroup?.(sec.name, '')?.then?.(refresh); } }, icon('plus', 14)) : null);
    if (sec.name) {
      head.addEventListener('contextmenu', (e) => { e.preventDefault(); groupMenu(sec, e.clientX, e.clientY, caret); });
      caret?.addEventListener('keydown', (e) => {
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); const r = caret.getBoundingClientRect(); groupMenu(sec, r.left, r.bottom, caret); }
      });
    }
    head.addEventListener('dragover', (e) => { if (!dragId && !dragRemoteKey) return; e.preventDefault(); clearMarks(); head.classList.add('st-drop-into'); });
    head.addEventListener('dragleave', () => head.classList.remove('st-drop-into'));
    head.addEventListener('drop', (e) => {
      const act = dropOnGroup({ id: dragId, remoteKey: dragRemoteKey }, sec.name);
      if (!act) return;
      e.preventDefault(); dragId = ''; dragRemoteKey = ''; clearMarks();
      if (act.kind === 'remote') setRemoteGroup(act.key, act.group, false); else applyMove(act.id, { group: act.group });
    });
    return head;
  }
  /** Add project: the Office's own addProject() flow (the same as Cmd/Ctrl+O) through the hook; the API call is the fallback. */
  function addProjectFlow() {
    if (hooks.addProject) hooks.addProject();
    else window.agentOffice.projects.add().catch((/** @type {any} */ e) => console.error(e));
  }
  /** The Projects heading "+" menu: Add project first, then New group (disabled while a search filter is active). */
  function projectsAddItems() {
    return [
      { label: t('studio.addProject'), onSelect: () => addProjectFlow() },
      { label: t('studio.newGroup'), disabled: Boolean(query), onSelect: () => { editing = { fresh: true }; draw(); } },
    ];
  }
  /** The Projects heading with its "new group" button, the new-group box, and the project cards under group headings. */
  function projectsList(/** @type {any[]} */ groups) {
    const cur = current();
    const target = editing?.projectId ? (view.projects || []).find((/** @type {any} */ p) => p.id === editing?.projectId) : cur;
    const heading = el('div', { class: 'st-head st-head-row' }, el('span', {}, t('studio.projects')),
      el('button', { class: 'st-add st-newgroup', title: t('studio.addMenu'), 'aria-haspopup': 'menu', onclick: (/** @type {MouseEvent} */ e) => {
        const r = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
        openMenu({ x: r.left, y: r.bottom + 2, items: projectsAddItems() });
      } }, icon('plus', 14)));
    const rKey = editing?.remoteKey || '';
    const rByKey = Boolean(editing?.byKey);
    const rTarget = rKey ? remoteGroups(view.remotes).find((r) => r.key === rKey) : null;
    const fresh = editing?.fresh ? [el('div', { class: 'st-sect-head st-sect-new' }, nameInput('', t('studio.newGroupPh', { project: rTarget?.name || target?.name || '' }), (v) => { if (rKey) setRemoteGroup(rKey, v, rByKey); else if (target) applyMove(target.id, { group: v }, rByKey); }))] : [];
    const remoteAll = remoteGroups(view.remotes, query);
    const remote = remoteAll.filter((g) => !g.group).map((g) => remoteEl(g));
    if (!groups.length && !remoteAll.length) return [heading, ...fresh, el('div', { class: 'st-empty' }, el('strong', {}, t('studio.noProjectsTitle')), el('span', {}, t('studio.noProjectsHint')), el('button', { type: 'button', onclick: () => addProjectFlow() }, t('studio.noProjectsAdd')))];
    const tags = showAccountTags(groups);
    const sections = pinSections([...groups, ...remoteAll.filter((g) => g.group)], view.pinned || [], view.groupColors);   // v3.183 grouped remote rows sit in their group
    const flat = sections.length === 1 && !sections[0].name && !sections[0].pinned;
    // a project that became current (a clicked notification selects it) inside a collapsed group opens that group and scrolls to the row
    const curId = groups.find((/** @type {any} */ g) => g.current)?.id || '';
    const forced = revealRequest;   // an explicit request (clicked notification) works even when the project is already current
    revealRequest = '';
    const want = forced || (curId !== revealedFor ? curId : '');
    if (want) {
      revealedFor = curId || revealedFor;
      const name = query ? '' : groupToReveal(sections, want, closedSect);
      if (name) { closedSect.delete(name); saveClosedSect(); }
      if (name || !query) revealScroll = want;
    }
    const pinRows = pinnedSessionRows();   // after the pinned projects, inside the one Pinned section
    const pinHead = () => el('div', { class: 'st-sect-head st-sect-fixed st-sect-pinned' }, el('span', { class: 'st-sect-name' }, t('studio.pinned')));
    return [heading, ...fresh, ...(pinRows.length && !sections.some((sec) => sec.pinned) ? [pinHead(), ...pinRows] : []), ...sections.flatMap((sec) => {
      if (sec.pinned) return [pinHead(), ...sec.items.map((g) => withMenu(groupEl(g, tags, ''), g)), ...pinRows];
      const cards = (!query && sec.name && closedSect.has(sec.name)) ? [] : sec.items.map((g) => (g.remote ? remoteEl(g, sec.color) : withDrag(groupEl(g, tags, sec.color), g)));
      return flat ? cards : [sectionHead(sec), ...cards];
    }), ...(remote.length && !flat ? [el('div', { class: 'st-sect-head st-sect-fixed' }, el('span', { class: 'st-sect-name' }, t('studio.remote.heading')))] : []), ...remote];
  }
  // One polite live region: a project that newly needs you is announced once (false -> true), never repeated per refresh.
  const live = el('div', { class: 'st-sr-live', 'aria-live': 'polite', role: 'status' });
  document.body.append(live);
  let needsBefore = /** @type {Set<string> | null} */ (null);
  function announceNeeds() {
    const now = new Set(view.projects.filter((/** @type {any} */ p) => projectRowView(p).needsYou).map((/** @type {any} */ p) => p.id));
    if (needsBefore) {
      const names = newlyNeedingYou(needsBefore, now).map((id) => view.projects.find((/** @type {any} */ p) => p.id === id)?.name).filter(Boolean);
      if (names.length) live.textContent = names.map((n) => t('studio.announceNeeds', { name: n })).join('. ');
    }
    needsBefore = now;
  }
  // The needs-you tint fades in only when a row newly needs you (trackNeedsFade), not on every redraw of the sidebar.
  let needsSeen = /** @type {Map<string, number>} */ (new Map());
  let fadeNow = /** @type {Set<string>} */ (new Set());
  function trackFade() {
    const ids = [...(view.projects || []).filter((/** @type {any} */ p) => projectRowView(p).needsYou).map((/** @type {any} */ p) => p.id),
      ...remoteGroups(view.remotes, query).filter((r) => remoteState(r) === 'needs').map((r) => `r:${r.key}`)];
    const r = trackNeedsFade(needsSeen, ids, Date.now());
    needsSeen = r.seen;
    fadeNow = r.fresh;
  }
  let teamOpen = false;   // Phase 3c the Team pin's chat list
  function draw() {
    noteCurrent(currentId());
    if (!on || dragId || dragRemoteKey) return;
    trackFade();
    newLabel.textContent = t('studio.newSession');
    newBtn.title = `${t('studio.newSession')} (${modLabel}N · ${t('studio.worktreeKey')} ${hooks.isMac ? '⌘⇧N' : 'Ctrl+Shift+Alt+N'})`;
    search.placeholder = t('studio.search');
    pins.replaceChildren(
      el('div', { class: 'st-row st-pin', onclick: () => hooks.selectHq() }, icon('home'), el('span', { class: 'st-title' }, t('studio.hq'))),
      ...(hooks.teamChats ? [el('div', { class: 'st-row st-pin', id: 'st-team-pin', onclick: () => { teamOpen = !teamOpen; draw(); } }, icon('team'), el('span', { class: 'st-title' }, t('teamChats.title'))), ...(teamOpen ? [hooks.teamChats.node] : [])] : []),
      el('div', { class: 'st-row st-pin', onclick: () => openBoard('board') }, icon('board'), el('span', { class: 'st-title' }, t('studio.board')),
        ...(needsYouCount > 0 ? [el('span', { class: 'st-needs-badge', title: t('studio.boardNeeds', { n: needsYouCount }) }, needsYouCount > 99 ? '99+' : String(needsYouCount))] : [])),
      el('div', { class: 'st-row st-pin', onclick: () => openBoard('reports') }, icon('report'), el('span', { class: 'st-title' }, t('studio.reports'))),
      // v3.141 the Office's Usage panel (tokens and cost) for the current project
      el('div', { class: 'st-row st-pin', title: t('studio.usageTitle'), onclick: () => hooks.showPanel('#usage-panel') }, icon('coins'), el('span', { class: 'st-title' }, t('studio.usage'))),
      // the Office's Mail panel (accounts, outbox); showPanel does nothing when mail is off
      el('div', { class: 'st-row st-pin', title: t('studio.mailTitle'), onclick: () => hooks.showPanel('#sb-panel-mail') }, icon('mail'), el('span', { class: 'st-title' }, t('studio.mail'))),
      el('div', { class: 'st-row st-pin', onclick: () => openBoard('routines') }, icon('clock'), el('span', { class: 'st-title' }, t('studio.routines'))),
      ...(hooks.isMac && globalThis.agentOffice?.meetings ? [el('div', { class: 'st-row st-pin', onclick: () => openBoard('meetings') }, icon('mic'), el('span', { class: 'st-title' }, t('studio.meetings')), el('span', { class: 'st-recdot', 'aria-hidden': 'true' }))] : []),
      el('div', { class: 'st-row st-pin', title: `${modLabel}K`, onclick: () => openPalette() }, icon('command'), el('span', { class: 'st-title' }, t('studio.commands')), el('span', { class: 'st-key' }, `${modLabel}K`)));
    lists.replaceChildren(...projectsList(studioGroups(view.projects, { query, currentId: rview?.active() || wview?.active() ? '' : currentId(), ordered: true })));
    if (revealScroll) { const row = lists.querySelector(`[data-project-id="${attrEsc(revealScroll)}"]`); if (row) { revealScroll = ''; /** @type {any} */ (row).scrollIntoView?.({ block: 'nearest' }); } }
    // paired machines: read-only (a remote target is send-as-task plus a read-only view, from HQ's board)
    machines.replaceChildren(...(devices.length ? [el('div', { class: 'st-head' }, t('studio.machines')),
      ...devices.map((d) => {
        const st = rdConnectState(d, api);
        const busy = rdBusy.has(d.id);
        return el('div', { class: 'st-device-wrap' },
          el('div', { class: `st-row st-device${d.online ? '' : ' st-dim'}`, title: d.online ? t('studio.online') : t('studio.offline'), onclick: () => hooks.showPanel('#machines-panel') },
            icon('device'), el('span', { class: 'st-title' }, d.name), d.online ? el('span', { class: 'st-online' }, t('studio.online')) : null,
            d.online ? el('button', { class: 'st-connect', type: 'button', disabled: st !== 'ready' || busy,
              title: t(st === 'ready' ? 'machines.connectTitle' : st === 'update' ? 'machines.connectNeedsUpdate' : 'machines.connectOff', { device: d.name }),
              onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); connectDevice(d); } }, t('machines.connect')) : null),
          rdNote[d.id] ? el('div', { class: 'st-sub st-warn' }, rdNote[d.id]) : null);
      })] : []));
    drawHandoffs();
    announceNeeds();
    drawTeam();
    // the footer: the current project's Claude account (main's user is the active project's; a picked project's label)
    const u = view.user || {};
    const cur = current();
    const label = cur?.account || u.account || '';
    const sameAsActive = !cur || cur.active;
    const who = (sameAsActive && (u.name || u.email)) || label;
    // v3.120 Studio UX: one account button with a menu (theme, Settings, accounts, back to the Office)
    account.replaceChildren(el('button', { class: 'st-account-btn', type: 'button', 'aria-haspopup': 'menu', title: t('studio.accountMenu'), onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); toggleMenu(); } },
      el('span', { class: 'st-avatar', 'aria-hidden': 'true' }, (who.trim()[0] || '?').toLocaleUpperCase()),
      el('div', { class: 'st-user', title: `${t('studio.account')}: ${label}` },
        el('span', { class: 'st-title' }, (sameAsActive && (u.name || u.email)) || label),
        el('span', { class: 'st-email' }, [sameAsActive && u.name ? u.email : '', label].filter(Boolean).join(' · '))),
      icon('chevron', 12)),
      themeButton(),
      el('button', { class: 'st-gear', type: 'button', title: `${t('studio.settings')} (${hooks.isMac ? '⌘,' : 'Ctrl+,'})`, 'aria-label': t('studio.settings'), onclick: () => openSettings() }, icon('gear', 16)));
    const fn = firstName(sameAsActive ? u.name : '');
    greeting.textContent = fn ? t('studio.greetingName', { name: fn }) : t('studio.greeting');
    drawStart(cur);
    drawHeader();
  }
  function drawStart(/** @type {any} */ cur) {
    start.hidden = !(starting || !hooks.hasSession());
    if (start.hidden) return;
    const keep = startProject.value || cur?.id || '';
    // the start pickers are redrawn on every refresh: syncSelect leaves an open (focused) one alone, or it would close
    syncSelect(startProject, view.projects.map((/** @type {any} */ p) => ({ value: p.id, label: p.name })),
      startProjectValue(view.projects, startChoice, cur?.id || keep));
    setProp(startProject, 'title', t('studio.project'));
    const proj = view.projects.find((/** @type {any} */ p) => p.id === startProject.value);
    startAccount.replaceChildren(el('span', { class: 'st-badge', title: t('studio.account') }, proj?.account || '—'),
      el('button', { type: 'button', class: 'st-link', title: t('studio.start.changeAccountTitle'), onclick: () => proj && hooks.projectSettings(proj.id) }, t('studio.start.changeAccount')));
    startWtLabel.textContent = t('studio.start.worktree');
    // v3.122 Who?: Me, or a team member allowed on this project (team mode on)
    const td = teamInfo();
    const whoList = td?.teamMode ? whoOptions(td.staff, startProject.value, td.projects, td.presets, td.lang) : [];
    const keepWho = startWho.value;
    // a picked member who is no longer valid stays picked (sending refuses with a note), never silently Me
    const staleName = keepWho && keepWho !== 'me' && !whoList.some((o) => o.value === keepWho) ? (startWho.selectedOptions[0]?.textContent || keepWho) : '';
    syncSelect(startWho, [...whoList.map((o) => ({ value: o.value, label: o.value === 'me' ? t('studio.team.me') : whoLabel(o.name, o.role) })),
      ...(staleName ? [{ value: keepWho, label: staleName }] : [])],
    staleName || whoList.some((o) => o.value === keepWho) ? keepWho : 'me');
    setProp(startWho, 'hidden', whoList.length < 2 && !staleName);
    const whoPicked = whoList.find((o) => o.value === startWho.value);
    startWhoAv.replaceChildren();
    startWhoAv.hidden = !whoPicked?.avatar || startWho.hidden;
    if (whoPicked?.avatar) fillAvatar(startWhoAv, whoPicked.avatar, null, 22);
    setProp(startWho, 'title', t('studio.team.who'));
    drawStartModels(proj?.id || '');
    setProp(startModel, 'title', t('chat.pick.modelTitle'));
    // v3.120 what a new tab of this project can apply (main's studio:models caps): a terminal tab offers neither
    // picker, a skip-permissions project or a desk shows its mode as held and cannot be given another one
    const can = startPickers(startLists.get(proj?.id || '')?.caps || null);
    setProp(startModel, 'hidden', !can.model);
    const caps = startLists.get(proj?.id || '')?.caps || null;
    const modeText = (/** @type {string} */ m) => (hasText(`chat.pick.mode.${m}`) ? t(`chat.pick.mode.${m}`) : m);
    const modeLabel = (/** @type {string} */ m) => (m ? modeText(m) : can.shownMode ? modeText(can.shownMode) : t('studio.start.modeDefault'));
    // v3.120 the account's reported modes (studio:models caps.modes), else START_MODES; Auto also turns on the project's Auto-approve
    const modes = Array.isArray(caps?.modes) && caps.modes.length ? ['', ...caps.modes] : START_MODES;
    const dv = can.mode ? startModeDefault({ current: startMode.value, touched: startModeTouched, fullAccessDefault, modes, noFullAccessDefault: caps?.noFullAccessDefault === true }) : '';   // app-wide Full access default
    syncSelect(startMode, (can.mode ? modes : ['']).map((m) => ({ value: m, label: modeLabel(m) })), dv);
    setProp(startMode, 'disabled', !can.mode);
    setProp(startMode, 'hidden', !can.model && !can.lock);
    setProp(startMode, 'title', `${t('chat.pick.modeTitle')}${can.lock ? ` · ${t(`chat.pick.why.${can.lock}`)}` : caps?.autoApprove ? ` · ${t('chat.pick.managerNoteTitle')}` : ''}`);
    startModeUi.refresh();
    startText.placeholder = t('studio.start.placeholder');
    startSend.title = `${t('studio.start.send')} (Enter)`;
    startSend.setAttribute('aria-label', t('studio.start.send'));
    startForm.hidden = !view.projects.length;
  }
  /**
   * v3.120 Studio UX: the start screen's models are the selected project's account's (main's per-account cache, filled
   * by a session or a short probe). Until the probe answers: only the default option and a loading line.
   */
  /** @type {Map<string, { models: any[], loading: boolean, at: number, caps?: { gui: boolean, modeLock: string, modes?: string[], autoApprove?: boolean, noFullAccessDefault?: boolean } | null }>} */
  const startLists = new Map();
  let startModelsAsked = '';
  let startModelsTimer = /** @type {any} */ (null);
  function drawStartModels(/** @type {string} */ projectId) {
    const got = startLists.get(projectId);
    const list = got?.models?.length ? got.models : START_MODELS.slice(0, 1).map((value) => ({ value, label: '', description: '' }));
    const loading = !got || got.loading;
    const mv = startModel.value;
    // the default option names the model it stands for when the account's list says ("Default (Opus 5.5)")
    const name = defaultModelName(list);
    const first = name ? t('chat.pick.model.default', { name }) : t('studio.start.modelDefault');
    syncSelect(startModel, [...list.map((/** @type {any} */ m) => ({ value: m.value, title: m.description || '', label: m.value ? (m.label || t(`chat.pick.model.${m.value}`)) : first })),
      ...(loading ? [{ value: '', label: t('studio.start.modelsLoading'), disabled: true }] : [])],
    list.some((/** @type {any} */ m) => m.value === mv) ? mv : '');
    startModel.classList.toggle('loading', loading);
    // a loaded list is asked again after a minute (a session of that account may have refreshed it)
    if (!projectId || (got && !got.loading && Date.now() - got.at < 60000) || startModelsAsked === projectId) return;
    startModelsAsked = projectId;
    api.chat.startModels(projectId).then((/** @type {any} */ r) => {
      startModelsAsked = '';
      const caps = r && typeof r.gui === 'boolean' ? { gui: r.gui, modeLock: typeof r.modeLock === 'string' ? r.modeLock : '', modes: Array.isArray(r.modes) ? r.modes.filter((/** @type {any} */ m) => typeof m === 'string') : [], autoApprove: r.autoApprove === true, noFullAccessDefault: r.noFullAccessDefault === true } : null;
      const had = JSON.stringify(startLists.get(projectId)?.caps || null);
      startLists.set(projectId, { models: Array.isArray(r?.models) ? r.models : [], loading: Boolean(r?.loading), at: Date.now(), caps });
      if (startProject.value === projectId) { if (had !== JSON.stringify(caps)) drawStart(current()); else drawStartModels(projectId); }
      if (r?.loading) { clearTimeout(startModelsTimer); startModelsTimer = setTimeout(() => { if (startProject.value === projectId && !start.hidden) drawStartModels(projectId); }, 1500); }
    }, () => { startModelsAsked = ''; startLists.set(projectId, { models: [], loading: false, at: Date.now() }); });
  }
  function drawHeader() {
    const pty = hooks.activePty();
    shown = null;
    let proj = null;
    for (const p of view.projects) { const s = p.running.find((/** @type {any} */ x) => x.ptyId === pty); if (s) { shown = s; proj = p; break; } }
    header.hidden = !on;
    if (!shown) { document.body.classList.remove('st-chat-locked'); for (const n of document.querySelectorAll('#terminal .chat-input, #terminal .chat-send, #terminal .chat-attach')) /** @type {HTMLButtonElement} */ (n).disabled = false; }
    if (headTitle.querySelector('input')) return;
    if (!shown || starting) {
      headTitle.textContent = starting ? t('studio.newSession') : '';
      headTitle.removeAttribute('title');
      headChips.replaceChildren();
      headState.replaceChildren();
      document.body.classList.remove('st-chat-needs');
      return;
    }
    headTitle.textContent = displayTitle(shown.title, t('studio.pastedText')) || t('studio.untitled');
    headTitle.title = t('studio.renameTitle');
    const chip = (/** @type {string} */ ic, /** @type {string} */ text, /** @type {string} */ tip) => (text ? el('span', { class: 'st-chip', title: `${tip}: ${text}` }, icon(ic, 12), el('span', {}, text)) : null);
    const tdh = shown.staffId ? teamInfo() : null;
    const member = tdh ? tdh.staff.find((/** @type {any} */ m) => m.id === shown.staffId) : null;
    const memberText = member ? [member.name, teamGroups({ staff: [member], presets: tdh.presets, lang: tdh.lang })[0]?.members[0]?.role].filter(Boolean).join(' · ') : '';
    headChips.replaceChildren(...[chip('team', memberText, t('studio.team.member')), chip('folder', proj?.name || '', t('studio.project')), chip('branch', shown.branch, t('studio.branch')), proj?.unpushed ? el('span', { class: 'st-chip st-unpushed', title: t('sidebar.unpushedTitle', { n: proj.unpushed > 999 ? '999+' : String(proj.unpushed) }) }, t('sidebar.unpushed', { n: proj.unpushed > 999 ? '999+' : String(proj.unpushed) })) : null, accountChip(proj)].filter((x) => x !== null));
    const lock = /** @type {{ device: string, unknown: boolean, handingOff?: boolean } | null} */ (chatLock(proj, remoteLink)) || (proj?.handingOff ? { device: '', unknown: false, handingOff: true } : null);
    document.body.classList.toggle('st-chat-locked', Boolean(lock));
    for (const n of document.querySelectorAll('#terminal .chat-input, #terminal .chat-send, #terminal .chat-attach')) /** @type {HTMLButtonElement} */ (n).disabled = Boolean(lock);
    if (lock) headChips.append(el('span', { class: 'st-locked-note', role: 'status' }, lock.handingOff ? t('studio.handoffInFlight') : lock.unknown ? t('main.handoffUnknown', { device: lock.device }) : t('studio.handedOffTo', { device: lock.device })));
    document.body.classList.toggle('st-chat-needs', Boolean(shown.waiting));
    headState.replaceChildren(...(shown.waiting ? [el('span', { class: 'st-wait' }, t('studio.waiting'))] : shown.busy ? [el('span', { class: 'st-spin' }), el('span', {}, t('studio.working'))] : []));
  }

  // v3.163 the project's account in its header is a picker: a click lists the accounts, a choice sets this project's
  // account (the existing projects:setAccount; tabs of the project restart on it and resume their own conversation)
  const acctMenu = el('div', { class: 'st-menu st-acct-menu', role: 'menu', hidden: true });
  document.body.append(acctMenu);
  function accountChip(/** @type {any} */ proj) {
    if (!proj?.account) return null;
    const choices = accountChoices(hooks.accounts?.() || [], proj.account);
    const text = el('span', {}, proj.account);
    if (!pickerUseful(choices)) return el('span', { class: 'st-chip', title: `${t('studio.account')}: ${proj.account}` }, icon('user', 12), text);
    return el('button', { class: 'st-chip st-chip-pick', type: 'button', 'aria-haspopup': 'menu', title: `${t('studio.account')}: ${proj.account} - ${t('studio.accountPick')}`,
      onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); openAcctMenu(/** @type {HTMLElement} */ (e.currentTarget), proj.id, choices, Boolean(proj.home)); } }, icon('user', 12), text, icon('chevronDown', 10));
  }
  function openAcctMenu(/** @type {HTMLElement} */ btn, /** @type {string} */ projectId, /** @type {any[]} */ choices, /** @type {boolean} */ pin = false) {
    if (!acctMenu.hidden) { acctMenu.hidden = true; return; }
    acctMenu.replaceChildren(el('div', { class: 'st-menu-head' }, t('studio.accountPick')),
      ...choices.map((c) => el('button', { class: 'st-menu-item', type: 'button', role: 'menuitemradio', 'aria-checked': String(c.current), onclick: () => {
        acctMenu.hidden = true;
        const id = accountToSet(choices, c.id, pin);
        if (id) hooks.setProjectAccount?.(projectId, id);
      } }, el('span', {}, c.label + (c.signedOut ? ` (${t('studio.accountSignedOut')})` : '')), c.current ? el('span', {}, '\u2713') : null)),
      el('div', { class: 'st-menu-note' }, t('studio.accountPickNote')));
    acctMenu.hidden = false;
    const a = btn.getBoundingClientRect();
    acctMenu.style.cssText = 'position: fixed; right: auto; bottom: auto; width: 240px;';
    const m = acctMenu.getBoundingClientRect();
    const p = anchorAbove({ left: a.left, top: a.bottom + 12 + m.height, bottom: a.bottom }, { width: 240, height: m.height }, { width: window.innerWidth, height: window.innerHeight });
    acctMenu.style.left = `${p.left}px`;
    acctMenu.style.top = `${Math.max(8, Math.min(a.bottom + 6, window.innerHeight - m.height - 8))}px`;
  }
  document.addEventListener('mousedown', (e) => { if (!acctMenu.hidden && e.target instanceof Node && !acctMenu.contains(e.target)) acctMenu.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !acctMenu.hidden) acctMenu.hidden = true; });

  // ---- v3.122 the Team section: members by department, live state, their open desks ----
  const teamInfo = () => { try { return hooks.sidebar()?.teamData?.() || null; } catch { return null; } };
  /** The "<projectId>|<staffId>" keys of desk sessions waiting for the person. */
  function waitingDesks() {
    /** @type {Set<string>} */
    const waiting = new Set();
    for (const p of view.projects) for (const s of p.running) if (s.staffId && s.waiting) waiting.add(`${p.id}|${s.staffId}`);
    return waiting;
  }
  // The project's staff live in Studio's animated scene above the chat (studio-scene.js): a desk per member beside the
  // agents (typing while their desk is busy, idle otherwise; a click opens the desk) and a "+" slot at the end whose
  // menu (add staff, role wizard, Team page) stays reachable when the project has no staff yet.
  const teamMenu = el('div', { class: 'st-menu st-team-menu', role: 'menu', hidden: true });
  document.body.append(teamMenu);
  let teamMenuClosedAt = 0; // a press that just closed the menu: the same press on the "+" must not reopen it
  document.addEventListener('mousedown', (e) => {
    if (teamMenu.hidden || !(e.target instanceof Node) || teamMenu.contains(e.target)) return;
    teamMenu.hidden = true;
    teamMenuClosedAt = Date.now();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !teamMenu.hidden) teamMenu.hidden = true; });
  function openTeamMenu(/** @type {number} */ x, /** @type {number} */ y) {
    if (!teamMenu.hidden) { teamMenu.hidden = true; return; }
    if (Date.now() - teamMenuClosedAt < 400) return;
    const item = (/** @type {string} */ label, /** @type {() => void} */ run) => el('button', { class: 'st-menu-item', type: 'button', role: 'menuitem', onclick: () => { teamMenu.hidden = true; run(); } }, el('span', {}, label));
    teamMenu.replaceChildren(item(t('staff.add'), () => hooks.sidebar()?.editMember?.(null)), item(t('staff.wizard.open'), () => openWizard()), item(t('studio.teamPage.open'), () => openTeam()));
    teamMenu.hidden = false;
    teamMenu.style.cssText = 'position: fixed; right: auto; bottom: auto; width: 220px;';
    teamMenu.style.left = `${Math.max(8, Math.min(x - 110, window.innerWidth - 228))}px`;
    teamMenu.style.top = `${Math.max(8, Math.min(y + 8, window.innerHeight - teamMenu.getBoundingClientRect().height - 8))}px`;
  }
  /** Hands the current project's staff to the scene; null (team mode off) removes them and the "+" slot. */
  function drawTeam() {
    const td = teamInfo();
    const pid = currentId();
    if (!td?.teamMode || !pid) { hooks.setSceneTeam?.(null); return; }
    const members = projectTeam({ staff: td.staff, presets: td.presets, desks: td.desks, projects: td.projects, waiting: waitingDesks(), lang: td.lang }, pid).map((m) => ({ ...m, label: `${m.role} · ${t(`studio.team.state.${m.state}`)}` }));
    hooks.setSceneTeam?.({ members, onOpen: (/** @type {string} */ id) => hooks.openDesk(pid, id), onMore: openTeamMenu });
  }

  // ---- the account menu (footer): Studio's theme, Settings, accounts, back to the Office ----
  const menu = el('div', { class: 'st-menu', role: 'menu', hidden: true });
  bar.append(menu);
  const studioTheme = () => { try { const v = localStorage.getItem(THEME_KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };
  function applyTheme() { const v = studioTheme(); if (v === 'system') document.body.removeAttribute('data-studio-theme'); else document.body.setAttribute('data-studio-theme', v); }
  applyTheme();
  function setStudioTheme(/** @type {string} */ v) { try { if (v === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, v); } catch { /* storage off */ } applyTheme(); refresh(); }
  // the footer's sun / moon: flips Studio between light and dark (the menu and Settings still offer "System")
  const darkNow = () => { const v = studioTheme(); return v === 'dark' || (v === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches); };
  function themeButton() {
    const dark = darkNow();
    const label = t(dark ? 'studio.themeToLight' : 'studio.themeToDark');
    return el('button', { class: 'st-gear st-theme', type: 'button', title: label, 'aria-label': label,
      onclick: () => setStudioTheme(darkNow() ? 'light' : 'dark') }, icon(dark ? 'sun' : 'moon', 16));
  }
  function toggleMenu(/** @type {boolean} */ force = menu.hidden) {
    menu.hidden = !force;
    if (menu.hidden) return;
    closeCtx();
    const item = (/** @type {string} */ ic, /** @type {string} */ label, /** @type {string} */ key, /** @type {() => void} */ run, /** @type {boolean} */ checked = false) =>
      el('button', { class: `st-menu-item${checked ? ' checked' : ''}`, role: 'menuitem', type: 'button', onclick: () => { menu.hidden = true; run(); } }, icon(ic, 14), el('span', { class: 'st-title' }, label), key ? el('span', { class: 'st-key' }, key) : null);
    const theme = studioTheme();
    const setTheme = (/** @type {string} */ v) => () => setStudioTheme(v);
    menu.replaceChildren(
      el('div', { class: 'st-menu-head' }, t('studio.theme')),
      item('monitor', t('studio.themeSystem'), '', setTheme('system'), theme === 'system'),
      item('sun', t('studio.themeLight'), '', setTheme('light'), theme === 'light'),
      item('moon', t('studio.themeDark'), '', setTheme('dark'), theme === 'dark'),
      el('div', { class: 'st-menu-sep' }),
      item('user', t('studio.accounts'), '', () => hooks.showAccounts()),
      item('gear', t('studio.settings'), hooks.isMac ? '⌘,' : 'Ctrl+,', () => openSettings()),
      item('office', t('studio.toOffice'), hooks.isMac ? '⌘⇧E' : 'Ctrl+Shift+E', () => hooks.toggle()));
    placeMenu();
  }
  // v3.157 the menu opens directly above the account button (left-aligned, its bottom edge just above it) inside the window
  function placeMenu() {
    const btn = account.querySelector('.st-account-btn');
    if (!btn) return;
    const a = btn.getBoundingClientRect();
    menu.style.cssText = 'position: fixed; right: auto; bottom: auto;';
    const w = Math.min(Math.max(a.width, 200), window.innerWidth - 16);
    menu.style.width = `${w}px`;
    const m = menu.getBoundingClientRect();
    const p = anchorAbove(a, { width: w, height: m.height }, { width: window.innerWidth, height: window.innerHeight });
    menu.style.left = `${p.left}px`;
    menu.style.top = `${p.top}px`;
  }
  document.addEventListener('mousedown', (e) => { if (!menu.hidden && e.target instanceof Node && !menu.contains(e.target) && !account.contains(e.target)) menu.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) menu.hidden = true; });

  /** The Board badge: main pushes the count with every HQ board change (hq:board) and answers hq.get() for the first paint. */
  const takeBoard = (/** @type {any} */ v) => {
    const n = Number.isFinite(v?.needsYou) ? Math.max(0, Math.floor(v.needsYou)) : 0;
    if (n === needsYouCount) return;
    needsYouCount = n;
    if (on) draw();
  };
  api.hq?.onBoard?.(takeBoard);
  Promise.resolve(api.hq?.get?.()).then(takeBoard).catch(() => {});

  // remote desktop Connect on a paired machine's row (same enable logic as the Machines panel, renderer/machines.js)
  const rdNote = /** @type {Record<string, string>} */ ({});
  const rdBusy = new Set();
  function connectDevice(/** @type {any} */ d) {
    rdBusy.add(d.id); delete rdNote[d.id]; draw();
    api.link.rdConnect(d.id).then((/** @type {any} */ r) => { if (!r?.ok) rdNote[d.id] = t(`machines.rdDeny.${rdDenyReason(r)}`, { device: d.name }); })
      .catch(() => { rdNote[d.id] = t('machines.rdDeny.error', { device: d.name }); }).finally(() => { rdBusy.delete(d.id); draw(); });
  }

  /** Incoming handoff offers (Accept / Decline) and running transfers, from the link view the Office's Devices panel reads. */
  const answered = new Set();
  function drawHandoffs() {
    const b = handoffBanner(remoteLink);
    handoffBox.hidden = !bannerVisible(b);
    if (handoffBox.hidden) { handoffBox.replaceChildren(); return; }
    const answer = (/** @type {string} */ id, /** @type {boolean} */ yes) => {
      if (answered.has(id)) return;
      answered.add(id);
      draw();
      Promise.resolve(api.link?.handoffAnswer?.(id, yes)).then((r) => { if (r && r.ok === false) throw new Error('rejected'); })
        .catch(() => { answered.delete(id); toast(t('studio.handoffFailed')); draw(); }).then(refresh);
    };
    handoffBox.replaceChildren(
      ...b.incoming.map((/** @type {any} */ x) => el('div', { class: 'st-handoff', id: `st-ho-${x.id}` },
        el('div', { class: 'st-sub' }, t('devices.handoff.offer', { device: x.deviceName, project: x.name })),
        x.stage === 'asking' || !x.stage
          ? el('div', { class: 'st-handoff-btns' },
            el('button', { type: 'button', class: 'st-connect', disabled: Boolean(x.answered) || answered.has(x.id), onclick: () => answer(x.id, true) }, t('devices.handoff.accept')),
            el('button', { type: 'button', class: 'st-connect', disabled: Boolean(x.answered) || answered.has(x.id), onclick: () => answer(x.id, false) }, t('devices.handoff.decline')))
          : el('div', { class: 'st-sub' }, x.stage === 'receiving' ? t('devices.handoff.receiving', { pct: percent(x.got, x.total) }) : t('devices.handoff.applying')))),
      ...b.outgoing.map((/** @type {any} */ x) => el('div', { class: 'st-sub st-handoff' },
        `${t('devices.handoff.out', { project: x.name, device: x.deviceName })} — `,
        x.stage === 'sending' ? t('devices.handoff.sending', { pct: percent(x.sent, x.total) }) : x.stage === 'failed' ? t('devices.handoff.failed', { reason: t(`main.handoffReason.${x.reason}`) }) : t(`devices.handoff.${x.stage}`))));
  }
  /** link:changed fires several times a second during a transfer: coalesce into one trailing refresh. */
  let linkTimer = 0;
  api.link?.onChange?.(() => { clearTimeout(linkTimer); linkTimer = window.setTimeout(() => { void refresh(); }, 250); });
  let refreshSeq = 0;
  async function refresh() {
    if (!on) return;
    const seq = ++refreshSeq;
    const [v, link] = await Promise.all([api.studio.sessions().catch(() => null), api.link?.get?.().catch(() => null)]);
    if (seq !== refreshSeq) return;   // a newer refresh started: drop this stale result
    if (v) view = v;
    remoteLink = link || null;
    loadToday();
    devices = Array.isArray(link?.devices) ? link.devices.filter((/** @type {any} */ d) => d && typeof d.name === 'string') : [];
    draw();
    loadStopCounts();
  }

  // ---- ⌘K command palette: the Office's own actions (app.js hooks.commands), then sessions and projects to jump to ----
  const palInput = /** @type {HTMLInputElement} */ (el('input', { type: 'search', class: 'st-pal-input' }));
  const palList = el('div', { class: 'st-pal-list', role: 'listbox' });
  const palette = el('div', { id: 'studio-palette', hidden: true, onmousedown: (/** @type {MouseEvent} */ e) => { if (e.target === palette) closePalette(); } },
    el('div', { class: 'st-pal', role: 'dialog', 'aria-modal': 'true' }, palInput, palList));
  document.body.append(palette);
  /** @type {(StudioCommand & { kind: string })[]} */
  let palItems = [];
  /** @type {(StudioCommand & { kind: string })[]} */
  let palShown = [];
  let palSel = 0;

  function paletteItems() {
    const cur = currentId();
    const cmds = (hooks.commands(cur) || []).map((c) => ({ ...c, kind: 'command' }));
    const sessions = [];
    const projects = [];
    for (const g of studioGroups(view.projects, { currentId: cur })) {
      for (const s of g.running) sessions.push({ id: `s:${s.ptyId}`, kind: 'session', label: `${g.name} · ${s.title}`, keywords: t('studio.running'), run: () => open(g.id, { n: s.n }) });
      for (const r of g.recent) sessions.push({ id: `r:${g.id}:${r.sessionId}`, kind: 'recent', label: `${g.name} · ${r.title}`, keywords: t('studio.recent'), run: () => open(g.id, { sessionId: r.sessionId }) });
      projects.push({ id: `p:${g.id}`, kind: 'project', label: g.name, keywords: `${t('studio.project')} ${g.account}`, run: () => { picked = g.id; hooks.selectProject(g.id); refresh(); } });
    }
    return [...cmds, ...sessions, ...projects];
  }
  function drawPalette() {
    palShown = filterPalette(palItems, palInput.value);
    palSel = Math.min(palSel, Math.max(0, palShown.length - 1));
    palList.replaceChildren(...(palShown.length ? palShown.map((it, i) => el('div', {
      class: `st-pal-row${i === palSel ? ' active' : ''}`, role: 'option', 'aria-selected': String(i === palSel),
      onmousemove: () => { if (palSel !== i) { palSel = i; drawPalette(); } }, onclick: () => runPalette(it),
    }, el('span', { class: 'st-title' }, it.label), el('span', { class: 'st-pal-kind' }, t(`studio.kind.${it.kind}`)))) : [el('div', { class: 'st-none' }, t('studio.noResults'))]));
    palList.querySelector('.st-pal-row.active')?.scrollIntoView?.({ block: 'nearest' });
  }
  function runPalette(/** @type {StudioCommand} */ it) {
    closePalette();
    try { it.run(); } catch (e) { console.error(e); }
  }
  /** ⌘K; `items` (v3.134 "Run template…") replaces the rows with these, `hint` the placeholder. */
  function openPalette(/** @type {StudioCommand[] | undefined} */ items = undefined, hint = '') {
    if (!on) return;
    hidePanel();
    palItems = Array.isArray(items) ? items : paletteItems();
    palInput.value = '';
    palInput.placeholder = hint || t('studio.paletteHint');
    palSel = 0;
    palette.hidden = false;
    drawPalette();
    palInput.focus();
  }
  function closePalette() { palette.hidden = true; }
  palInput.addEventListener('input', () => { palSel = 0; drawPalette(); });
  palInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); } else if (e.key === 'ArrowDown') { e.preventDefault(); palSel = Math.min(palSel + 1, palShown.length - 1); drawPalette(); } else if (e.key === 'ArrowUp') { e.preventDefault(); palSel = Math.max(palSel - 1, 0); drawPalette(); } else if (e.key === 'Enter') { e.preventDefault(); const it = palShown[palSel]; if (it) runPalette(it); }
  });

  // ---- An Office sidebar panel (team, accounts, MCP, devices) shown on its own over Studio ----
  // body.studio hides #sidebar; body.studio-panel shows it as a floating card with only that panel (style.css), so the
  // panel is the Office's own element with its own handlers, not a copy.
  const panelBack = el('div', { id: 'studio-panel-back', hidden: true, onmousedown: () => hidePanel() });
  document.body.append(panelBack);
  /** @type {{ el: HTMLDetailsElement, open: boolean, stored: Map<string, string | null> } | null} */
  let panelWas = null;   // the shown panel's open state and stored ao.panel.* values before showPanel opened it
  /** @type {{ el: HTMLElement, selector: string } | null} */
  let floatShown = null;   // a floating Office panel (FLOATS) shown over Studio
  /** The ao.panel.* values in localStorage (the Office's remembered open panels). */
  function panelStore() {
    /** @type {Map<string, string | null>} */
    const m = new Map();
    try {
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('ao.panel.')) m.set(k, localStorage.getItem(k)); }
    } catch { /* no storage */ }
    return m;
  }
  function restorePanelStore(/** @type {Map<string, string | null>} */ was) {
    try {
      for (const k of panelStore().keys()) if (!was.has(k)) localStorage.removeItem(k);
      for (const [k, v] of was) if (v !== null) localStorage.setItem(k, v);
    } catch { /* no storage */ }
  }
  function showPanel(/** @type {string} */ selector) {
    const sb = document.getElementById('sidebar');
    if (on && FLOATS.includes(selector)) return showFloat(selector);
    const target = /** @type {HTMLElement | null} */ (sb?.querySelector(selector) || null);
    if (!on || !sb || !target || target.hidden) return false;
    if (panelWas || floatShown) hidePanel();   // another panel was shown: put it back first
    let top = target;
    while (top.parentElement && top.parentElement !== sb) top = top.parentElement;
    for (const c of sb.children) c.classList.toggle('studio-shown', c === top);
    if (top.tagName === 'DETAILS') {
      const d = /** @type {HTMLDetailsElement} */ (top);
      panelWas = { el: d, open: d.open, stored: panelStore() };
      d.open = true;   // fires the Office's toggle handler, which stores it: hidePanel puts both back
    }
    document.body.classList.add('studio-panel');
    panelBack.hidden = false;
    return true;
  }
  /**
   * v3.122 a floating Office panel outside the sidebar (Usage, Machines): the Office opens it with its own show(), which
   * fills it and keeps refreshing it while it is open; Studio only centres it as a card (body.studio-float).
   */
  function showFloat(/** @type {string} */ selector) {
    const target = /** @type {HTMLElement | null} */ (document.querySelector(selector));
    if (!target) return false;
    if (panelWas || floatShown) hidePanel();
    if (!hooks.openFloat?.(selector) || target.hidden) return false;
    floatShown = { el: target, selector };
    target.classList.add('studio-shown');
    document.body.classList.add('studio-float');
    panelBack.hidden = false;
    return true;
  }
  function hidePanel() {
    const float = floatShown;
    floatShown = null;
    if (float) {
      float.el.classList.remove('studio-shown');
      document.body.classList.remove('studio-float');
      hooks.closeFloat?.(float.selector);   // the Office's own hide(): stops its refresh timer
    }
    // the panel's open state and the Office's stored value as they were before showPanel (the toggle event is async:
    // the stored values are put back after the Office's own toggle handler has run)
    const was = panelWas;
    panelWas = null;
    if (was) {
      if (was.el.open !== was.open) { was.el.addEventListener('toggle', () => restorePanelStore(was.stored), { once: true }); was.el.open = was.open; }
      else restorePanelStore(was.stored);
    }
    document.body.classList.remove('studio-panel');
    panelBack.hidden = true;
    for (const c of document.getElementById('sidebar')?.children || []) c.classList.remove('studio-shown');
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('studio-panel') && !document.querySelector('.sb-modal-backdrop')) hidePanel();
  });

  return {
    /** prefs.fullAccessDefault changed: the start screen preselects Full access (until a mode is picked). */
    setFullAccessDefault(/** @type {unknown} */ value) { fullAccessDefault = value === true; },
    /** Studio on or off: body.studio, the sidebar and the start screen; the Office's elements are only hidden. */
    setOn(/** @type {boolean} */ value) {
      on = Boolean(value);
      document.body.classList.toggle('studio', on);
      if (!on) { document.body.classList.remove('studio-board'); closePalette(); hidePanel(); settingsPage.close(); teamPage.close(); }
      bar.hidden = !on; sideToggle.hidden = !on;
      header.hidden = !on;
      menu.hidden = true;
      starting = false;
      start.hidden = true;
      clearInterval(timer);
      if (on) { timer = window.setInterval(refresh, REFRESH_MS); refresh(); }
    },
    isOn: () => on,
    /** The View menu's Show / Hide sidebar while Studio is on. */
    toggleSidebar: () => flipSide(),
    /** The Office changed (projects, tabs, the active session): redraw with fresh data. */
    changed() { if (!on) return; clearTimeout(soon); soon = window.setTimeout(refresh, 250); },
    /** ⌘N, ⌘K, ⌘1…9 (src/studio-keys.mjs) */
    newSession,
    /** ⌘⇧N: the start screen with a new worktree */
    newWorktreeSession: () => newSession({ worktree: true }),
    /** ⌘L: the composer (the start screen's when it is shown) */
    focusStart() { if (!start.hidden) { startText.focus(); return true; } return false; },
    openPalette,
    /** v3.122 Studio's Settings page, at a section ('general', 'voice', …); the Office popup outside Studio. */
    openSettings,
    /** v3.124 Studio's Team page at a tab; the Office's Team panel outside Studio. */
    openTeam,
    openBoard,
    focusSearch() { search.focus(); search.select(); },
    /** An Office sidebar panel on its own over Studio ('#sb-panel-team', '.sb-accounts', …); false when it is not there. */
    showPanel,
    hidePanel,
    /** The project ⌘N and ⌘1…9 act on, or ''. */
    currentProject: currentId,
    selectIndex(/** @type {number} */ i) {
      const id = currentId();
      const s = shownSessions()[i];
      if (id && s) open(id, { n: s.n });
    },
  };
}
