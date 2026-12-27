// Left sidebar: collapsible panels PROJECTS (one project per row), ACCOUNTS, DEVICES (devices.js) and CONNECTIONS (v3.43).
// The structure is rebuilt only when the project/account list changes; office stats update in place
// (so an open <select> or a name being typed is not disrupted by 500 ms data). A language change redraws everything.
import { hasText, locale, onLang, t } from './i18n.js';
import { modLabel, platform } from './platform.js';
import { mountMeetings } from './meetings.js';
import { voiceSettingsRows, voiceControls } from './voice.js';
import { conversationControls } from './voice-conversation.js';
import { applyDraft } from '../src/draft-apply.mjs';
import { accountChoices, accountToSet } from '../src/studio-account-picker.mjs';
import { guardNameInput } from '../src/inline-name.mjs';
import { awayRow } from './away-ui.js';
import { icloudSection } from './icloud-backup.js';
import { OFFICE_ORDER } from '../src/settings-model.mjs';
import { economyEffects, meterView, amountText } from '../src/economy-view.mjs';
import { isBossHere, projectStatus } from '../src/project-status.mjs';
import { BOSS_MODEL_CHOICES, bossModelChoices, cap, claudeVersionChoices, isCustomModelId } from '../src/engine-caps.mjs';
import { modelName } from '../src/studio-ux.mjs';
import { showHaikuManagerHint } from '../src/effective-model-hint.mjs';
import { teamRows, openMemberEditor } from './staff.js';
import { openRoleWizard } from './role-wizard.js';
import { createMail } from './mail.js';
import { groupProjects, groupNames, cleanGroup, GROUP_MAX } from '../src/project-groups.mjs';

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}


/** The project's subline summary: "2 çalışan · 5 teslim" (src/project-status.mjs). */
const statsText = (s) => projectStatus(s, t);

/** The default account's name in the selected language (main stores it as 'Varsayılan'). */
const labelOf = (a) => (a.id === 'default' ? t('sidebar.defaultLabel') : a.label);

const pad2 = (n) => String(n).padStart(2, '0');
/** Reset time: "14:30" if within 24 hours, otherwise "Pzt 09:00" / "Mon 09:00". */
function resetText(ms, now) {
  const d = new Date(ms);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return ms - now < 24 * 3600e3 ? hm : `${t(`sidebar.days.${d.getDay()}`)} ${hm}`;
}
/** "3 dk önce", "2 sa önce", "1 gün önce". */
function agoText(ms, now) {
  const m = Math.max(0, Math.round((now - ms) / 60000));
  if (m < 1) return t('sidebar.justNow');
  if (m < 60) return t('sidebar.minAgo', { n: m });
  const hr = Math.round(m / 60);
  return hr < 24 ? t('sidebar.hrAgo', { n: hr }) : t('sidebar.dayAgo', { n: Math.round(hr / 24) });
}
const STALE_MS = 30 * 60e3;
const OLD_READING_MS = 15 * 60e3; // v3.155: a reading older than this shows when it was measured
/** "12:57" today, "Mon 12:57" otherwise. */
function clock(ms, now) {
  const d = new Date(ms);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return now - ms < 24 * 3600e3 ? hm : `${t(`sidebar.days.${d.getDay()}`)} ${hm}`;
}

/** "$3.52" under $10, "$170" above (an estimate at list prices; contract v3.13). */
const usdText = (v) => `$${(Number(v) || 0).toLocaleString(locale(), { maximumFractionDigits: v < 10 ? 2 : 0, minimumFractionDigits: v < 10 && v > 0 ? 2 : 0 })}`;
/** The project row's usage line: "≈ $12 today". */
export function costText(b) {
  return b && b.total > 0 ? t('sidebar.costLine', { usd: usdText(b.usd) }) : t('sidebar.costNone');
}

/** The usage line's tooltip: what the amount is, and the cache discount (cost against the full input price). */
export function costTip(b) {
  const tip = t('sidebar.costTitle');
  return b && b.total > 0 ? `${tip}\n${t('sidebar.costRatio', { pct: Math.round((b.pct || 0) * 100) })}` : tip;
}

export function mountSidebar(el, on) {
  let projects = [];
  let accounts = [];
  let claudeModels = {}; // account id → versioned Claude ids (live list)
  let agyAuth = null; // Antigravity's login (v3.24, main's AgyAuth); null until main answers
  let cmdAuth = null; // Command Code's login (v3.30, main's CmdAuth); null until main answers
  // The Antigravity / Command Code rows (v3.30): true = added via Add account, false = removed, null = the old rule
  let showAgy = null;
  let showCmd = null;
  let ocAuth = null; // OpenCode's logins (v3.40, main's OcAuth); null until main answers
  let showOc = null;
  let addMenu = false; // the Add account type menu is open (v3.30)
  let ocLoginMenu = false; // the OpenCode login chooser is open: normal (device code) vs one provider (v3.40)
  let addFor = null; // the project whose Account dropdown opened the type menu (v3.36): a new Claude account goes to it
  let activeId = null;
  let status = new Map();
  let dirGone = new Set(); // projects whose folder no longer exists
  let unpushed = new Map(); // project id → local commits on no remote
  let asleep = new Set(); // projects whose main claude sleeps (src/sleep.js)
  let attn = new Map(); // projectId → 'permission' | 'done' (main's notification state)
  let stats = new Map();
  let briefs = new Map(); // projectId → { usd, total, pct } today's token usage (main's tokens:brief, v3.13)
  let projKey = '';
  let acctKey = '';
  let editing = null; // { id: string | null } — account name being edited (null id = new account)
  let langSetting = 'auto';
  /** @type {{ code: string, name: string }[]} */
  let languages = []; // locales/*.json (from main, LanguageInfo.languages)

  // bot color: body color of the office bots (↺ = the theme's default)
  const botInput = h('input', { type: 'color', class: 'sb-color', oninput: (e) => on.setBotColor?.(e.target.value) });
  const botLabel = h('span', {});
  const botReset = h('button', { class: 'sb-x', onclick: () => on.setBotColor?.(null) }, '↺');
  const botRow = h('div', { class: 'sb-botcolor' }, botLabel, botInput, botReset);
  // language: Automatic (system) and the languages in locales/; language names in their own language (the file's "_name")
  const langLabel = h('span', {});
  const langSelect = h('select', { class: 'sb-acct sb-lang', onchange: (e) => on.setLanguage?.(e.target.value) });
  const langRow = h('div', { class: 'sb-botcolor sb-langrow', 'data-settings-section': 'language' }, langLabel, langSelect);
  // theme (v3.1): Auto (per project) or one theme for the whole office; each option's tooltip is its description
  let themeSetting = 'auto';
  /** @type {{ name: string, description: string, isBuiltin: boolean }[]} */
  let themeChoices = [];
  const themeLabel = h('span', {});
  const themeSelect = h('select', { class: 'sb-acct sb-lang sb-theme', onchange: (e) => on.setTheme?.(e.target.value) });
  const themeRow = h('div', { class: 'sb-botcolor sb-langrow' }, themeLabel, themeSelect);
  // appearance (v3.74): the chrome's look (8-bit | Claude) and mode (System | Light | Dark); Theme stays the office palette
  let lookSetting = 'pixel';
  let modeSetting = 'system';
  const lookLabel = h('span', {});
  const lookSelect = h('select', { class: 'sb-acct sb-lang', id: 'sb-look', onchange: (e) => on.setLook?.(e.target.value) });
  const lookRow = h('div', { class: 'sb-botcolor sb-langrow' }, lookLabel, lookSelect);
  const modeLabel = h('span', {});
  const modeSelect = h('select', { class: 'sb-acct sb-lang', id: 'sb-mode', onchange: (e) => on.setMode?.(e.target.value) });
  const modeRow = h('div', { class: 'sb-botcolor sb-langrow' }, modeLabel, modeSelect);
  // The Claude look sets the headings in sentence case (style.css); "MCP" keeps its capitals there (.sb-keepcase).
  // The 8-bit look gets the plain string, as before.
  function renderMcpHead() {
    const text = t('sidebar.mcp');
    mcpHead.replaceChildren(...(lookSetting === 'claude' && text.startsWith('MCP ') ? [h('span', { class: 'sb-keepcase' }, 'MCP'), text.slice(3)] : [text]));
  }
  function renderAppearance() {
    lookLabel.textContent = t('sidebar.look');
    modeLabel.textContent = t('sidebar.mode');
    lookSelect.replaceChildren(...[['pixel', t('sidebar.lookPixel')], ['claude', t('sidebar.lookClaude')]]
      .map(([v, label]) => h('option', { value: v, selected: lookSetting === v }, label)));
    modeSelect.replaceChildren(...[['system', t('sidebar.modeSystem')], ['light', t('sidebar.modeLight')], ['dark', t('sidebar.modeDark')]]
      .map(([v, label]) => h('option', { value: v, selected: modeSetting === v }, label)));
  }
  // resume the last session on launch (claude --continue)
  const resumeLabel = h('span', {});
  const resumeBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setResume?.(e.target.checked) });
  const resumeRow = h('label', { class: 'sb-botcolor sb-langrow' }, resumeLabel, resumeBox);
  // interrupted turns carry on by themselves at launch (main's src/resume.js); needs "continue last session"
  const resumeWorkLabel = h('span', {});
  const resumeWorkBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setResumeWork?.(e.target.checked) });
  const resumeWorkRow = h('label', { class: 'sb-botcolor sb-langrow sb-subpref' }, resumeWorkLabel, resumeWorkBox);
  const syncResumeWork = () => {
    resumeWorkBox.disabled = !resumeBox.checked;
    resumeWorkRow.classList.toggle('is-disabled', !resumeBox.checked);
  };
  // manager mode: the boss delegates the work to agents (plugin, AGENT_OFFICE_MANAGER); sessions started afterwards
  const managerLabel = h('span', {});
  const managerBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setManager?.(e.target.checked) });
  const managerRow = h('label', { class: 'sb-botcolor sb-langrow' }, managerLabel, managerBox);
  // Claude in Chrome (--chrome) for every Claude session; sessions started afterwards
  const chromeLabel = h('span', {});
  const chromeBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setChrome?.(e.target.checked) });
  const chromeRow = h('label', { class: 'sb-botcolor sb-langrow' }, chromeLabel, chromeBox);
  // v3.83 team: the TEAM panel (staff kept in Agent Office, renderer/staff.js); off = no panel
  let team = { teamMode: false, staff: [], presets: [] };
  let desks = [];   // v3.83 main's desk states
  let showAllTeam = false;   // the Office (no Team page): the "All (N)" link lists everyone in the sidebar
  const teamLabel = h('span', {});
  const teamBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.team?.setMode(e.target.checked) });
  const teamRow = h('label', { class: 'sb-botcolor sb-langrow' }, teamLabel, teamBox);
  const teamHead = h('span', {});
  const teamList = h('ul', { class: 'sb-list', id: 'sb-team' });
  const addStaffBtn = h('button', { class: 'sb-add', id: 'sb-add-staff', onclick: () => editMember(null) });
  const wizardBtn = h('button', { class: 'sb-add', id: 'sb-role-wizard', onclick: () => openWizard() });   // v3.84
  // every session also gets the other office projects' MCP servers (contract v3.9); sessions started afterwards
  const shareMcpLabel = h('span', {});
  const shareMcpBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setShareMcp?.(e.target.checked) });
  const shareMcpRow = h('label', { class: 'sb-botcolor sb-langrow' }, shareMcpLabel, shareMcpBox);
  // an idle running session whose MCP servers changed restarts in its conversation (contract v3.11)
  const fullAccessDefaultLabel = h('span', {});
  const fullAccessDefaultBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setFullAccessDefault?.(e.target.checked) });
  const fullAccessDefaultRow = h('label', { class: 'sb-botcolor sb-langrow' }, fullAccessDefaultLabel, fullAccessDefaultBox);
  const reloadMcpLabel = h('span', {});
  const reloadMcpBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setReloadMcp?.(e.target.checked) });
  const reloadMcpRow = h('label', { class: 'sb-botcolor sb-langrow' }, reloadMcpLabel, reloadMcpBox);
  // Claude Code tabs shown as a conversation, the terminal one click away (contract v3.80, chat.js)
  // v3.120 the experience: the Office (default) or Studio, a Claude Code view in the same window (⌘⇧E switches too)
  let experienceValue = 'office';
  const experienceLabel = h('span', {});
  const experienceSelect = h('select', { class: 'sb-acct sb-lang', onchange: (e) => on.setExperience?.(e.target.value) });
  const experienceRow = h('label', { class: 'sb-botcolor sb-langrow', 'data-settings-section': 'experience' }, experienceLabel, experienceSelect);
  const chatViewLabel = h('span', {});
  const chatViewBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setChatView?.(e.target.checked) });
  const chatViewRow = h('label', { class: 'sb-botcolor sb-langrow' }, chatViewLabel, chatViewBox);
  // the office drawn in 3D instead of 8-bit pixels (contract v3.81, office3d.js)
  const office3dLabel = h('span', {});
  const office3dBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setOffice3d?.(e.target.checked) });
  const office3dRow = h('label', { class: 'sb-botcolor sb-langrow' }, office3dLabel, office3dBox);
  // a project at the usage limit moves to its backup account, and back after the reset (contract v3.17)
  const fallbackLabel = h('span', {});
  const fallbackBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setFallback?.(e.target.checked) });
  const fallbackRow = h('label', { class: 'sb-botcolor sb-langrow' }, fallbackLabel, fallbackBox);
  // sleep idle background sessions after N minutes (0 = off); main's src/sleep.js has the rules
  const SLEEP_CHOICES = [0, 15, 30, 60];
  let sleepMinutes = 30;
  const sleepLabel = h('span', {});
  const sleepSelect = h('select', { class: 'sb-acct sb-lang sb-sleep', onchange: (e) => on.setSleep?.(Number(e.target.value)) });
  const sleepRow = h('div', { class: 'sb-botcolor sb-langrow' }, sleepLabel, sleepSelect);
  // v3.133 economy mode: one switch for every project that does not override it (main's src/economy.js)
  let economyGlobal = false;
  const economyLabel = h('span', {});
  const economyBox = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => on.setEconomy?.(e.target.checked) });
  const economyRow = h('label', { class: 'sb-botcolor sb-langrow' }, economyLabel, economyBox);
  // keep computer awake (v3.78): Off | While agents work | Always; main's src/keep-awake.js has the rules
  const KEEP_AWAKE_CHOICES = ['off', 'working', 'always'];
  let keepAwake = 'working';
  const keepAwakeLabel = h('span', {});
  const keepAwakeSelect = h('select', { class: 'sb-acct sb-lang', id: 'sb-keepawake', onchange: (e) => on.setKeepAwake?.(e.target.value) });
  const keepAwakeRow = h('div', { class: 'sb-botcolor sb-langrow', 'data-settings-section': 'keep-awake' }, keepAwakeLabel, keepAwakeSelect);
  // v3.123 About: the running version and the way back to What's new
  const aboutLabel = h('span', {});
  const whatsNewBtn = h('button', { class: 'sb-btn', onclick: () => { closeModal(); on.openWhatsNew?.(); } });
  const aboutRow = h('div', { class: 'sb-botcolor sb-langrow', 'data-settings-section': 'about' }, aboutLabel, whatsNewBtn);
  const projHead = h('span', {});
  const acctHead = h('span', {});
  const addProjectBtn = h('button', { class: 'sb-add', id: 'sb-add-project', onclick: () => on.addProject() });
  // "Resume unfinished work" (v3.8): main checks every tab; the result shows under the button for a while
  const resumeAllBtn = h('button', { class: 'sb-add sb-resume-all', id: 'sb-resume-all', onclick: () => on.resumeUnfinished?.() });
  const resumeNote = h('div', { class: 'sb-note', id: 'sb-resume-note', hidden: true });
  let noteTimer = null;
  const projList = h('ul', { class: 'sb-list', id: 'sb-projects' });
  const acctList = h('ul', { class: 'sb-list', id: 'sb-accounts' });
  // v3.43: collapsible panels (open/closed is remembered on this computer): PROJECTS, ACCOUNTS, DEVICES (devices.js adds
  // its own after ACCOUNTS) and MCP (v3.44: every server the active project's sessions get). The whole sidebar scrolls.
  const mcpList = h('ul', { class: 'sb-list', id: 'sb-mcp' });
  const mcpLive = h('ul', { class: 'sb-list', id: 'sb-mcp-live' });   // servers the running chat really loaded (incl. claude.ai connectors)
  const mcpLiveNote = h('div', { class: 'sb-note', id: 'sb-mcp-live-note', hidden: true });
  const mcpHead = h('span', {});
  const mcpNote = h('div', { class: 'sb-note', id: 'sb-mcp-note', hidden: true });
  const addMcpBtn = h('button', { class: 'sb-add', id: 'sb-add-mcp', onclick: () => openMcpForm() });
  let mcpKey = null;
  // v3.85 the MAIL panel (renderer/mail.js): accounts and the outbox of drafts waiting for the person
  const mail = on.mail ? createMail({ h, t, api: on.mail, openModal, closeModal }) : null;
  // Meetings (macOS only): record bar, list and detail from renderer/meetings.js
  const meetingsView = on.meetings ? mountMeetings({ api: on.meetings, t, projects: () => (on.meetingsProjects?.() || Promise.resolve([])) }) : null;
  function panel(id, head, body, cls = '') {
    let open = true;
    try { open = localStorage.getItem(`ao.panel.${id}`) !== '0'; } catch {}
    const d = h('details', { class: `sb-panel ${cls}`, id: `sb-panel-${id}`, open }, h('summary', { class: 'sb-head sb-head-row' }, head), body);
    d.addEventListener('toggle', () => { try { localStorage.setItem(`ao.panel.${id}`, d.open ? '1' : '0'); } catch {} });
    return d;
  }
  el.append(
    panel('team', [teamHead], h('div', { class: 'sb-top' }, teamList, addStaffBtn, wizardBtn), 'sb-team-panel'),
    panel('projects', [projHead], h('div', { class: 'sb-top', id: 'sb-top' }, projList, addProjectBtn, resumeAllBtn, resumeNote)),
    panel('accounts', [acctHead], h('div', { class: 'sb-panel-body' }, acctList), 'sb-accounts'),
    panel('mcp', [mcpHead], h('div', { class: 'sb-panel-body' }, mcpNote, mcpList, mcpLiveNote, mcpLive, addMcpBtn), 'sb-mcp-panel'),
    ...(meetingsView ? [panel('meetings', [h('span', {}, t('meetings.title'), h('span', { class: 'st-recdot', 'aria-hidden': 'true' }))], meetingsView.el, 'sb-meetings-panel')] : []),
    ...(mail ? [panel('mail', [mail.head], mail.body, 'sb-mail-panel')] : []),
  );
  el.querySelector('#sb-panel-mcp')?.addEventListener('toggle', () => renderMcp(true)); // re-read Claude Code's files

  /** Text of the persistent elements (headings, buttons, sublines). */
  function renderChrome() {
    projHead.textContent = t('sidebar.projects');
    acctHead.textContent = t('sidebar.accounts');
    renderMcpHead();
    addMcpBtn.textContent = t('sidebar.mcpAdd');
    addMcpBtn.title = t('sidebar.mcpAddTitle');
    addProjectBtn.textContent = t('sidebar.addProject');
    addProjectBtn.title = t('sidebar.addProjectTitle', { mod: modLabel });
    resumeAllBtn.textContent = t('sidebar.resumeUnfinished');
    resumeAllBtn.title = t('sidebar.resumeUnfinishedTitle');
    botLabel.textContent = t('sidebar.botColor');
    botInput.title = t('sidebar.botColorTitle');
    botReset.title = t('sidebar.botColorReset');
    langLabel.textContent = t('sidebar.language');
    resumeLabel.textContent = t('sidebar.resume');
    resumeRow.title = t('sidebar.resumeTitle');
    resumeWorkLabel.textContent = t('sidebar.resumeWork');
    resumeWorkRow.title = t('sidebar.resumeWorkTitle');
    managerLabel.textContent = t('sidebar.manager');
    chromeLabel.textContent = t('sidebar.chrome');
    chromeRow.title = t('sidebar.chromeTitle');
    teamLabel.textContent = t('staff.mode');
    teamRow.title = t('staff.modeTitle');
    teamHead.textContent = t('staff.panel');
    addStaffBtn.textContent = t('staff.add');
    mail?.redraw();
    wizardBtn.textContent = t('staff.wizard.open');
    wizardBtn.title = t('staff.wizard.openTitle');
    managerRow.title = t('sidebar.managerTitle');
    shareMcpLabel.textContent = t('sidebar.shareMcp');
    shareMcpRow.title = t('sidebar.shareMcpTitle');
    fullAccessDefaultLabel.textContent = t('sidebar.fullAccessDefault');
    fullAccessDefaultRow.title = t('sidebar.fullAccessDefaultTitle');
    reloadMcpLabel.textContent = t('sidebar.reloadMcp');
    reloadMcpRow.title = t('sidebar.reloadMcpTitle');
    experienceLabel.textContent = t('sidebar.experience');
    aboutLabel.textContent = t('sidebar.about', { version: on.appVersion?.() || '' });
    whatsNewBtn.textContent = t('sidebar.whatsNew');
    experienceRow.title = t('sidebar.experienceTitle');
    experienceSelect.replaceChildren(...['office', 'studio'].map((v) => h('option', { value: v }, t(v === 'studio' ? 'sidebar.experienceStudio' : 'sidebar.experienceOffice'))));
    experienceSelect.value = experienceValue;
    chatViewLabel.textContent = t('sidebar.chatView');
    chatViewRow.title = t('sidebar.chatViewTitle');
    office3dLabel.textContent = t('sidebar.office3d');
    office3dRow.title = t('sidebar.office3dTitle');
    fallbackLabel.textContent = t('sidebar.fallback');
    fallbackRow.title = t('sidebar.fallbackTitle');
    sleepLabel.textContent = t('sidebar.sleep');
    sleepRow.title = t('sidebar.sleepTitle');
    economyLabel.textContent = t('sidebar.economy');
    economyRow.title = t('sidebar.economyTitle');
    renderSleep();
    keepAwakeLabel.textContent = t('sidebar.keepAwake');
    keepAwakeRow.title = t('sidebar.keepAwakeTitle');
    renderKeepAwake();
    langSelect.title = t('sidebar.languageTitle');
    themeLabel.textContent = t('sidebar.theme');
    renderAppearance();
    renderLanguages();
    renderThemes();
  }
  /** Tooltip of a theme option: the theme's description; the built-ins' come from the locale files. */
  function themeDesc(c) {
    if (c.description) return c.description;
    if (!c.isBuiltin) return '';
    return t(c.name === 'forest' ? 'sidebar.themeForestTitle' : 'sidebar.themeClassicTitle');
  }
  function renderThemes() {
    const known = themeChoices.some((c) => c.name === themeSetting);
    const cur = known ? themeSetting : 'auto';
    themeSelect.replaceChildren(
      h('option', { value: 'auto', selected: cur === 'auto', title: t('sidebar.themeAutoTitle') }, t('sidebar.themeAuto')),
      ...themeChoices.map((c) => h('option', { value: c.name, selected: cur === c.name, title: themeDesc(c) }, c.name)),
    );
    // the closed picker shows the chosen theme's description
    const chosen = themeChoices.find((c) => c.name === cur);
    themeSelect.title = chosen ? themeDesc(chosen) || chosen.name : t('sidebar.themeAutoTitle');
  }
  function renderSleep() {
    sleepSelect.replaceChildren(...SLEEP_CHOICES.map((n) =>
      h('option', { value: String(n), selected: n === sleepMinutes }, n ? t('sidebar.sleepAfter', { n }) : t('sidebar.sleepOff'))));
  }
  function renderKeepAwake() {
    const labels = { off: t('sidebar.keepAwakeOff'), working: t('sidebar.keepAwakeWorking'), always: t('sidebar.keepAwakeAlways') };
    keepAwakeSelect.replaceChildren(...KEEP_AWAKE_CHOICES.map((v) => h('option', { value: v, selected: v === keepAwake }, labels[v])));
  }
  function renderLanguages() {
    langSelect.replaceChildren(
      h('option', { value: 'auto', selected: langSetting === 'auto' }, t('sidebar.auto')),
      ...languages.map((l) => h('option', { value: l.code, selected: langSetting === l.code }, l.name)),
    );
  }
  renderChrome();
  el.querySelector('#sb-panel-team').hidden = true;   // v3.83 until team mode is known on

  // Settings popups: the project popup collects its changes as a draft and applies them on Save (account first, it
  // may restart the tabs); Cancel / Escape / a click outside discards. The global popup applies each change at once.
  /** @type {Map<string, () => unknown> | null} */
  let draft = null;
  const queue = (key, fn) => draft?.set(key, fn);

  const engineOfRow = (p) => (p.engine === 'agy' || p.engine === 'commandcode' || p.engine === 'opencode' ? p.engine : 'claude');
  /**
   * A row control with its label (contract v3.36): every engine shows it; one the engine can't honour (src/engine-caps.mjs)
   * is disabled, its reason in the title and in a small line shown on hover or focus.
   */
  function control(p, feature, label, sel, extraClass = '') {
    const c = cap(engineOfRow(p), feature, { projectFiles: p.projectFiles === true }); // v3.38: some need the toggle
    const reason = c.ok ? '' : t(`sidebar.na.${c.reason}`);
    if (reason) { sel.disabled = true; sel.title = reason; }
    return h('label', {
      class: 'sb-acct-wrap' + (reason ? ' sb-na-wrap' : '') + extraClass, title: reason || null, tabindex: reason ? '0' : null,
      onclick: (e) => e.stopPropagation(),
    }, h('span', { class: 'sb-acct-label' }, label), sel, reason ? h('span', { class: 'sb-na', role: 'note' }, reason) : null);
  }

  // The project's account (contract v2.1, v3.36): the Claude accounts, then Antigravity and Command Code (each one
  // login), then "New account…" (the Add account type menu). Choosing Antigravity or Command Code sets the project's
  // engine (main's projects:setEngine: refused or cancelled, the select goes back); choosing a Claude account sets the
  // engine back to Claude Code and the account. p.accountId stays the Claude account while another engine runs.
  const NEW_ACCOUNT = '__new__';
  const ENGINE_OPT = { agy: '__engine:agy', commandcode: '__engine:commandcode', opencode: '__engine:opencode' }; // opencode: v3.40
  function accountSelect(p) {
    const engine = engineOfRow(p);
    const now = engine === 'claude' ? p.accountId : ENGINE_OPT[engine];
    const sel = h('select', {
      class: 'sb-acct',
      title: t('sidebar.accountTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => {
        const v = e.target.value;
        if (v === NEW_ACCOUNT) { // the type menu lives in the ACCOUNTS list: close the popup, open the menu there
          e.target.value = now;
          closeModal();
          addMenu = true; addFor = p.id;
          renderAccounts();
          // v3.122 Studio hides this sidebar: show the accounts panel on its own over Studio (Studio's inline form)
          if (document.body.classList.contains('studio')) on.showPanel?.('.sb-accounts');
          acctList.querySelector('.sb-add-menu')?.scrollIntoView?.({ block: 'nearest' });
          return;
        }
        queue('account', async () => {
          const eng = Object.keys(ENGINE_OPT).find((k) => ENGINE_OPT[k] === v) || null;
          // leaving agy/cmd for another Claude account: the account first, so the restarted tabs use it
          const leaving = !eng && engine !== 'claude';
          // the Studio picker's rule: the same account still counts while the project remembers a stale home account
          const setTo = eng ? null : accountToSet(accountChoices(accounts, p.accountId), v, Boolean(p.homeAccount));
          if (leaving && setTo) await on.setAccount(p.id, setTo);
          if (eng || engine !== 'claude') {
            const r = await on.setEngine?.(p.id, eng);
            if (!r || r.refused) { // failed: the old account again, if it was already moved
              if (leaving && setTo) await on.setAccount(p.id, p.accountId);
              return;
            }
          }
          if (!eng && !leaving && setTo) await on.setAccount(p.id, setTo);
        });
      },
    }, accounts.map((a) => h('option', { value: a.id, selected: now === a.id }, labelOf(a))));
    if (!accounts.some((a) => a.id === p.accountId)) {
      sel.append(h('option', { value: p.accountId, selected: now === p.accountId }, '?'));
    }
    const engineOpt = (value, selected, label) => h('option', { value, selected }, label);
    if (agyShown() || engine === 'agy') {
      sel.append(engineOpt(ENGINE_OPT.agy, engine === 'agy', t('sidebar.engineAgy') + (agyAuth?.email ? ` · ${agyAuth.email}` : '')));
    }
    if (cmdShown() || engine === 'commandcode') {
      sel.append(engineOpt(ENGINE_OPT.commandcode, engine === 'commandcode', t('sidebar.engineCommandcode')));
    }
    if (ocShown() || engine === 'opencode') { // contract v3.40
      sel.append(engineOpt(ENGINE_OPT.opencode, engine === 'opencode', t('sidebar.engineOpencode')));
    }
    sel.append(h('option', { value: NEW_ACCOUNT }, t('sidebar.newAccount')));
    return control(p, 'account', t('sidebar.account'), sel);
  }

  // How the project's boss works (contract v3.10): the global setting, delegates (manager mode) or does it itself.
  // Applies when the project's Claude starts next; main restarts its idle tabs right away.
  const MANAGER_VALUES = { default: null, on: true, off: false };
  function managerSelect(p) {
    const now = typeof p.manager === 'boolean' ? (p.manager ? 'on' : 'off') : 'default';
    const sel = h('select', {
      class: 'sb-acct sb-mode',
      title: t('sidebar.projectManagerTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('manager', () => on.setProjectManager?.(p.id, MANAGER_VALUES[e.target.value] ?? null)),
    },
    h('option', { value: 'default', selected: now === 'default' }, t('sidebar.projectManagerDefault')),
    h('option', { value: 'on', selected: now === 'on' }, t('sidebar.projectManagerOn')),
    h('option', { value: 'off', selected: now === 'off' }, t('sidebar.projectManagerOff')));
    return control(p, 'manager', t('sidebar.projectManager'), sel);
  }

  // Claude in Chrome for this project: the app-wide setting, on or off. Applies when the project's Claude starts next.
  function chromeSelect(p) {
    const now = typeof p.chrome === 'boolean' ? (p.chrome ? 'on' : 'off') : 'default';
    const sel = h('select', {
      class: 'sb-acct sb-mode',
      title: t('sidebar.projectChromeTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('chrome', () => on.setProjectChrome?.(p.id, MANAGER_VALUES[e.target.value] ?? null)),
    },
    h('option', { value: 'default', selected: now === 'default' }, t('sidebar.projectChromeDefault')),
    h('option', { value: 'on', selected: now === 'on' }, t('sidebar.projectChromeOn')),
    h('option', { value: 'off', selected: now === 'off' }, t('sidebar.projectChromeOff')));
    return control(p, 'chrome', t('sidebar.projectChrome'), sel);
  }

  // The model of the project's boss session (contract v3.27): Auto (claude's default) or one model, `--model`.
  const claudeModelLabel = (v) => (v === 'sonnet' ? t('sidebar.bossModelSonnet') : v === 'opus' ? t('sidebar.bossModelOpus')
    : v === 'haiku' ? t('sidebar.bossModelHaiku') : v === 'fable' ? t('sidebar.bossModelFable') : '');
  // Custom model id (contract v3.73), Claude Code only: "Custom…" as the last option of both model pickers shows a field
  // for a model id the lists do not know. A stored value that is not listed opens it filled. An empty field is Auto;
  // an id main would refuse is marked and changes nothing.
  const CUSTOM_MODEL = '__custom__';
  // the Custom fields holding a refused id; Save stays disabled while any does (the popup sets saveButton)
  const badFields = new Set();
  let saveButton = null;
  const syncSave = () => { if (saveButton) saveButton.disabled = badFields.size > 0; };
  const customModelOf = (p, stored, listed) => (engineOfRow(p) === 'claude' && isCustomModelId(stored) && !listed.includes(stored) ? stored : '');
  function customModelField(key, stored, apply) {
    const commit = () => {
      const v = input.value.trim();
      const bad = v !== '' && !isCustomModelId(v);
      input.setAttribute('aria-invalid', String(bad));
      if (bad) badFields.add(key); else badFields.delete(key);
      syncSave();
      if (bad) draft?.delete(key); else queue(key, () => apply(v === '' ? null : v));
    };
    const input = h('input', {
      class: 'sb-input', value: stored, hidden: !stored, maxLength: 100, autocomplete: 'off',
      placeholder: t('sidebar.modelCustomPh'), title: t('sidebar.modelCustomTitle'),
      onclick: (e) => e.stopPropagation(),
      oninput: commit,
    });
    /** The picker changed: the field shows for "Custom…" only, and what it holds becomes the pending value. */
    const picked = (value) => {
      input.hidden = value !== CUSTOM_MODEL;
      if (!input.hidden) { commit(); input.focus(); } else { badFields.delete(key); syncSave(); } // a hidden field is not applied
    };
    return { input, picked };
  }
  // Claude's choices: the aliases, then the versioned ids of the project's account (main sends them: claudeModels)
  const claudeChoices = (p, saved) => [...BOSS_MODEL_CHOICES.claude.filter((c) => !c.value.startsWith('claude-')),
    ...claudeVersionChoices(claudeModels[p.accountId || 'default'], saved)];
  function bossModelSelect(p) {
    // per engine (contract v3.36)
    const choices = engineOfRow(p) === 'claude' ? claudeChoices(p, p.bossModel) : bossModelChoices(engineOfRow(p));
    // another engine's model left behind by an engine switch is not a custom id (main reads it as Auto)
    const typed = customModelOf(p, p.bossModel, [...Object.values(BOSS_MODEL_CHOICES).flat(), ...choices].map((c) => c.value));
    const now = typed ? CUSTOM_MODEL : choices.some((c) => c.value === p.bossModel) ? p.bossModel : 'auto';
    const opt = (v, label) => h('option', { value: v, selected: now === v }, label);
    const custom = engineOfRow(p) === 'claude' ? customModelField('bossModel', typed, (v) => on.setBossModel?.(p.id, v)) : null;
    const sel = h('select', {
      class: 'sb-acct sb-mode',
      title: t('sidebar.bossModelTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => {
        const v = e.target.value;
        if (v !== CUSTOM_MODEL) queue('bossModel', () => on.setBossModel?.(p.id, v === 'auto' ? null : v));
        custom?.picked(v);
      },
    },
    opt('auto', t('sidebar.bossModelAuto')), ...choices.map((c) => opt(c.value, claudeModelLabel(c.value) || c.label)),
    custom ? opt(CUSTOM_MODEL, t('sidebar.modelCustom')) : null);
    const wrap = control(p, 'bossModel', t('sidebar.bossModel'), sel);
    if (custom) wrap.append(custom.input);
    if (engineOfRow(p) === 'claude') showEffectiveModel(p, sel, wrap);
    return wrap;
  }
  // Auto passes no --model, so claude inherits ANTHROPIC_MODEL or a saved `/model` default (contract v3.53): the Auto
  // option names it ("Auto · Haiku (account default)"), and a manager inheriting Haiku gets a one-line hint.
  function showEffectiveModel(p, sel, wrap) {
    const autoOpt = sel.querySelector('option[value="auto"]');
    const hint = h('span', { class: 'sb-model-hint', role: 'note', hidden: true }, t('sidebar.bossModelHaikuManager'));
    wrap.append(hint);
    Promise.resolve(on.effectiveModel?.(p.id)).then((eff) => {
      if (!eff || !autoOpt) return;
      const model = claudeModelLabel(eff.family) || eff.model;
      const source = t(eff.source === 'env' ? 'sidebar.modelSourceEnv' : eff.source === 'managed' ? 'sidebar.modelSourceManaged' : eff.source === 'project' ? 'sidebar.modelSourceProject' : 'sidebar.modelSourceAccount');
      autoOpt.textContent = t('sidebar.bossModelAutoInherited', { model, source });
      // the model the chat runs right now wins over the configured one (it may differ after a switch)
      Promise.resolve(on.runningModel?.(p.id)).then((run) => { if (run) autoOpt.textContent = t('sidebar.bossModelAutoRunning', { model: modelName(run) }); });
      const update = () => { hint.hidden = !showHaikuManagerHint(sel.value, eff); };
      sel.addEventListener('change', update);
      update();
    }).catch((e) => console.error(e));
  }

  // "Let Agent Office add its files to this project" (contract v3.38): off by default; Antigravity and Command Code only.
  function projectFilesToggle(p) {
    const box = h('input', {
      type: 'checkbox', class: 'sb-files', checked: p.projectFiles === true, title: t('sidebar.projectFilesTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('projectFiles', () => on.setProjectFiles?.(p.id, e.target.checked)),
    });
    return control(p, 'projectFiles', t('sidebar.projectFiles'), box);
  }

  // v3.83 team: several desks may work in this project at once, each in its own worktree (userData/work); team mode only
  // v3.86 the project's group in the PROJECTS list: a name (the ones in use are offered), empty for none
  function groupInput(p) {
    const id = `sb-groups-${p.id}`;
    const input = h('input', {
      class: 'sb-input', value: p.group || '', maxLength: GROUP_MAX, placeholder: t('sidebar.groupPh'), list: id,
      onclick: (e) => e.stopPropagation(),
      oninput: (e) => queue('group', () => on.setGroup?.(p.id, cleanGroup(e.target.value))),
    });
    return h('label', { class: 'sb-acct-wrap', title: t('sidebar.groupTitle'), onclick: (e) => e.stopPropagation() },
      h('span', { class: 'sb-acct-label' }, t('sidebar.group')), input,
      h('datalist', { id }, ...groupNames(projects).map((g) => h('option', { value: g }))));
  }

  function parallelToggle(p) {
    if (!team.teamMode || p.engine && p.engine !== 'claude') return null;
    const box = h('input', {
      type: 'checkbox', class: 'sb-files', checked: p.parallel === true, title: t('staff.parallelTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('parallel', () => on.team?.setParallel(p.id, e.target.checked)),
    });
    return h('label', { class: 'sb-acct-wrap', title: t('staff.parallelTitle'), onclick: (e) => e.stopPropagation() }, h('span', { class: 'sb-acct-label' }, t('staff.parallel')), box);
  }

  // "Auto-approve permission prompts" (contract v3.71): off by default; Claude Code only. The title says what still asks.
  function autoApproveToggle(p) {
    const box = h('input', {
      type: 'checkbox', class: 'sb-files', checked: p.autoApprove === true, title: t('sidebar.autoApproveTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('autoApprove', () => on.setAutoApprove?.(p.id, e.target.checked)),
    });
    return control(p, 'autoApprove', t('sidebar.autoApprove'), box);
  }

  // v3.133 economy per project: Inherit (the global switch), On or Off; the note lists what it sets right now
  function economySelect(p) {
    const now = p.economy === 'on' || p.economy === 'off' ? p.economy : 'inherit';
    const opt = (v, label) => h('option', { value: v, selected: now === v }, label);
    const sel = h('select', {
      class: 'sb-acct sb-mode', title: t('sidebar.economyTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('economy', () => on.setProjectEconomy?.(p.id, e.target.value)),
    }, opt('inherit', t(economyGlobal ? 'sidebar.economyInheritOn' : 'sidebar.economyInheritOff')), opt('on', t('sidebar.economyOn')), opt('off', t('sidebar.economyOff')));
    const fx = economyEffects(p, { globalOn: economyGlobal, sleepMinutes });
    const parts = [
      fx.contextCap ? t('sidebar.economyCap', { cap: '300K' }) : '',
      fx.agentModel ? t('sidebar.economyAgents') : '',
      fx.savings ? t('sidebar.economySavings') : '',
      fx.shareMcp ? t('sidebar.economyMcp') : '',
      fx.sleepMinutes ? t('sidebar.economySleep', { minutes: fx.sleepMinutes }) : '',
    ].filter(Boolean);
    const note = h('div', { class: 'sb-eco-note', hidden: !parts.length }, parts.join(' · '));
    return h('div', { class: 'sb-eco' }, control(p, 'contextCap', t('sidebar.economyProject'), sel), note);
  }
  // v3.133 token budget: daily and/or weekly, in millions of tokens or USD; empty = none
  function budgetControl(p) {
    const b = p.budget || {};
    const unit0 = b.unit === 'usd' ? 'usd' : 'tokens';
    const scale = (u) => (u === 'usd' ? 1 : 1e6);
    const save = () => {
      const u = unitSel.value;
      const d = Number(daily.value) * scale(u);
      const w = Number(weekly.value) * scale(u);
      const v = d > 0 || w > 0 ? { ...(d > 0 ? { daily: d } : {}), ...(w > 0 ? { weekly: w } : {}), unit: u } : null;
      queue('budget', () => on.setBudget?.(p.id, v));
    };
    const num = (v, ph) => h('input', { type: 'number', min: '0', step: 'any', class: 'sb-budget-in', placeholder: ph, value: v ? String(v / scale(unit0)) : '', onclick: (e) => e.stopPropagation(), onchange: save });
    const daily = num(b.daily, t('sidebar.budgetDaily'));
    const weekly = num(b.weekly, t('sidebar.budgetWeekly'));
    const unitSel = h('select', { class: 'sb-acct sb-mode', onclick: (e) => e.stopPropagation(), onchange: save },
      h('option', { value: 'tokens', selected: unit0 === 'tokens' }, t('sidebar.budgetTokens')), h('option', { value: 'usd', selected: unit0 === 'usd' }, 'USD'));
    const box = h('span', { class: 'sb-budget-edit', title: t('sidebar.budgetEditTitle') }, daily, weekly, unitSel);
    return control(p, 'cost', t('sidebar.budget'), box);
  }
  // v3.133 the thin budget meter under a project row's cost line (hidden without a budget)
  function fillBudgetBar(bar, id) {
    const v = meterView(briefs.get(id));
    bar.hidden = !v;
    bar.className = `sb-budget${v ? ` ${v.level}` : ''}`;
    bar.title = v ? t('sidebar.budgetMeter', { pct: v.pct, used: amountText(v.used, v.unit), limit: amountText(v.limit, v.unit), period: t(`sidebar.budget_${v.period}`) }) : '';
    /** @type {HTMLElement} */ (bar.firstChild).style.width = `${v?.width || 0}%`;
    return bar;
  }

  // "Use my shared MCP servers" (contract v3.128): off by default; Claude Code only. The title says what it costs.
  // MCP guard: "MCP servers: all / only selected" (Project.mcpOnly). Existing projects stay on "all". Saved with the popup.
  function mcpOnlyControl(p) {
    const chosen = new Set(Array.isArray(p.mcpOnly) ? p.mcpOnly : []);
    const sel = h('select', { class: 'sb-select' },
      h('option', { value: 'all' }, t('sidebar.mcpOnlyAll')), h('option', { value: 'some' }, t('sidebar.mcpOnlySome')));
    sel.value = Array.isArray(p.mcpOnly) ? 'some' : 'all';
    const list = h('div', { class: 'sb-note', title: t('sidebar.mcpOnlyTitle') });
    const note = h('div', { class: 'sb-note' }, t('sidebar.mcpOnlyNote'));
    const apply = () => queue('mcpOnly', () => on.setProjectMcpOnly?.(p.id, sel.value === 'some' ? [...chosen] : null));
    const fill = (names) => {
      list.replaceChildren(...[...new Set([...names, ...chosen])].map((n) => h('label', { class: 'sb-acct-wrap', onclick: (e) => e.stopPropagation() },
        h('input', { type: 'checkbox', checked: chosen.has(n), onchange: (e) => { if (e.target.checked) chosen.add(n); else chosen.delete(n); apply(); } }), h('span', {}, n))));
      list.hidden = note.hidden = sel.value !== 'some';
    };
    sel.onchange = () => { list.hidden = note.hidden = sel.value !== 'some'; apply(); };
    fill([]);
    Promise.resolve(on.listMcpNames?.(p.id)).then((names) => fill(Array.isArray(names) ? names : [])).catch(() => {});
    return h('div', {}, control(p, 'appMcp', t('sidebar.mcpOnly'), sel), list, note);
  }

  // MCP guard notice and failed-server badges for a project row (state pushed by main from the chat's stream-json)
  const mcpGuards = new Map();
  function mcpGuardRow(p) {
    const g = mcpGuards.get(p.id);
    if (!g || (!g.thrashing && !(g.failed || []).length)) return null;
    return h('div', { class: 'sb-meta sb-mcp-guard', onclick: (e) => e.stopPropagation() },
      g.thrashing ? h('span', { class: 'sb-tag sb-warn', role: 'alert' }, t('sidebar.mcpThrash', { count: g.toolCount == null ? '?' : g.toolCount })) : null,
      g.thrashing ? h('button', { class: 'sb-btn', onclick: (e) => { e.stopPropagation(); openProjectSettings(p); } }, t('sidebar.mcpThrashFix')) : null,
      ...(g.failed || []).map((f) => h('span', { class: 'sb-tag sb-warn', title: t('sidebar.mcpFailedTitle') }, t('sidebar.mcpFailed', { name: f.name, status: f.status }))));
  }

  function shareMcpToggle(p) {
    const box = h('input', {
      type: 'checkbox', class: 'sb-files', checked: p.shareMcp === true, title: t('sidebar.projectShareMcpTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('shareMcp', () => on.setProjectShareMcp?.(p.id, e.target.checked)),
    });
    return control(p, 'appMcp', t('sidebar.projectShareMcp'), box);
  }

  // "Skip permissions" (contract v3.72): off by default; Claude Code only. The title says nothing asks anymore.
  function skipPermissionsToggle(p) {
    const box = h('input', {
      type: 'checkbox', class: 'sb-files', checked: p.skipPermissions === true, title: t('sidebar.skipPermissionsTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('skipPermissions', () => on.setSkipPermissions?.(p.id, e.target.checked)),
    });
    return control(p, 'skipPermissions', t('sidebar.skipPermissions'), box);
  }

  // Auto-develop teammate action items: shows the effective value (explicit choice, else on with skip permissions / auto-approve)
  function autoDevelopToggle(p) {
    const on0 = p.autoDevelop === true;   // off unless explicitly turned on
    const box = h('input', {
      type: 'checkbox', class: 'sb-files', checked: on0, title: t('sidebar.autoDevelopTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('autoDevelop', () => on.setAutoDevelop?.(p.id, e.target.checked)),
    });
    return control(p, 'autoDevelop', t('sidebar.autoDevelop'), box);
  }

  // The model the project's agents run on (contract v3.14): Auto (the boss picks per agent) or one pinned model.
  // Applies like the boss setting: next start, idle tabs right away.
  const AGENT_ALIASES = ['sonnet', 'haiku', 'opus'];
  const isFable = (v) => /^(claude-)?fable\b/.test(v);
  const isOpusPin = (v) => typeof v === 'string' && /^(opus|claude-opus-)/i.test(v);
  function agentModelSelect(p) {
    // v3.68, v3.73: after the three aliases, the rest of the Claude Code boss choices (Fable, the full ids)
    // Fable has no worker file entry on Antigravity and Command Code, so it is offered on Claude Code projects only
    // other engines take only the fallback ids (projects.js AGENT_MODELS)
    const all = engineOfRow(p) === 'claude' ? claudeChoices(p, p.agentModel) : bossModelChoices('claude');
    const more = all.filter((c) => !AGENT_ALIASES.includes(c.value) && (engineOfRow(p) === 'claude' || !isFable(c.value)));
    const listed = [...AGENT_ALIASES, ...more.map((c) => c.value)];
    const typed = customModelOf(p, p.agentModel, listed);
    const now = typed ? CUSTOM_MODEL : listed.includes(p.agentModel) ? p.agentModel : 'auto';
    const opt = (v, label) => h('option', { value: v, selected: now === v }, label);
    const custom = engineOfRow(p) === 'claude' ? customModelField('agentModel', typed, (v) => on.setAgentModel?.(p.id, v)) : null;
    const sel = h('select', {
      class: 'sb-acct sb-mode',
      title: t('sidebar.agentModelTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => {
        const v = e.target.value;
        if (v !== CUSTOM_MODEL) queue('agentModel', () => on.setAgentModel?.(p.id, v === 'auto' ? null : v));
        custom?.picked(v);
      },
    },
    opt('auto', economyEffects(p, { globalOn: economyGlobal }).agentModel ? t('sidebar.economyValue', { value: 'Sonnet' }) : t('sidebar.agentModelAuto', { model: 'Sonnet' })), opt('sonnet', t('sidebar.agentModelSonnet')),
    opt('haiku', t('sidebar.agentModelHaiku')), opt('opus', t('sidebar.agentModelOpus')),
    ...more.map((c) => opt(c.value, c.label)),
    custom ? opt(CUSTOM_MODEL, t('sidebar.modelCustom')) : null);
    const wrap = control(p, 'agentModel', t('sidebar.agentModel'), sel);
    if (custom) wrap.append(custom.input);
    // v3.127: a saved Opus pin stays as the person chose it; the hint only names the cost
    if (isOpusPin(p.agentModel)) wrap.append(h('div', { class: 'sb-note' }, t('sidebar.agentModelOpusHint')));
    return wrap;
  }

  // When the project's Claude summarizes its conversation (contract v3.15): Auto (Claude Code's own window) or a cap
  // in tokens. Applies like the agent model: next start, idle tabs right away.
  // Auto means no cap (Claude Code's own window); Full pins the model's whole window (1M)
  const CONTEXT_CAP_CHOICES = [[100000, '100K'], [150000, '150K'], [200000, '200K'], [400000, '400K']];
  const CONTEXT_CAP_FULL = 1000000;
  function contextCapSelect(p) {
    const known = [...CONTEXT_CAP_CHOICES.map(([v]) => v), CONTEXT_CAP_FULL];
    const now = known.includes(p.contextCap) ? String(p.contextCap) : 'auto';
    const opt = (v, label) => h('option', { value: v, selected: now === v }, label);
    const sel = h('select', {
      class: 'sb-acct sb-mode',
      title: t('sidebar.contextCapTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('contextCap', () => on.setContextCap?.(p.id, e.target.value === 'auto' ? null : Number(e.target.value))),
    },
    opt('auto', economyEffects(p, { globalOn: economyGlobal }).contextCap ? t('sidebar.economyValue', { value: '300K' }) : t('sidebar.contextCapAuto')),   // v3.133
    ...CONTEXT_CAP_CHOICES.map(([v, label]) => opt(String(v), label)),
    opt(String(CONTEXT_CAP_FULL), t('sidebar.contextCapFull')));
    return control(p, 'contextCap', t('sidebar.contextCap'), sel);
  }

  // Token savings (contract v3.20): Off, Normal (the default: no field) or Strict; the subagents' step budget and the
  // tool output caps (accounts.js SAVINGS). Applies like the context cap: next start, idle tabs right away.
  function savingsSelect(p) {
    const now = ['off', 'strict'].includes(p.savings) ? p.savings : 'normal';
    const opt = (v, label) => h('option', { value: v, selected: now === v }, label);
    const sel = h('select', {
      class: 'sb-acct sb-mode',
      title: t('sidebar.savingsTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('savings', () => on.setSavings?.(p.id, e.target.value)),
    },
    opt('off', t('sidebar.savingsOff')), opt('normal', economyEffects(p, { globalOn: economyGlobal }).savings ? t('sidebar.economyValue', { value: t('sidebar.savingsStrict') }) : t('sidebar.savingsNormal')), opt('strict', t('sidebar.savingsStrict')));
    return control(p, 'savings', t('sidebar.savings'), sel);
  }

  // The program the project's tabs run (contract v3.22, v3.25): a read-only tag since v3.36; the Account dropdown
  // picks it (Claude accounts, Antigravity, Command Code, OpenCode).
  function engineTag(p) {
    const engine = engineOfRow(p);
    if (engine === 'claude') return h('span', { class: 'sb-tag sb-engine', title: t('sidebar.engineTitle'), 'aria-label': t('sidebar.engine') }, t('sidebar.engineClaude'));
    if (engine === 'opencode') return h('span', { class: 'sb-tag sb-agy', title: t('sidebar.ocHintTitle') }, t('sidebar.ocHint')); // v3.40
    return engine === 'commandcode'
      ? h('span', { class: 'sb-tag sb-agy', title: t('sidebar.cmdHintTitle') }, t('sidebar.cmdHint'))
      : h('span', { class: 'sb-tag sb-agy', title: t('sidebar.agyHintTitle') }, t('sidebar.agyHint'));
  }

  // The account the project continues on when its own reaches the usage limit (contract v3.17): none, any other
  // logged-in account with quota left, or one account. Nothing restarts when it changes.
  function backupSelect(p) {
    const now = p.backupAccount === 'auto' || accounts.some((a) => a.id === p.backupAccount) ? p.backupAccount : 'none';
    const opt = (v, label) => h('option', { value: v, selected: now === v }, label);
    const sel = h('select', {
      class: 'sb-acct sb-mode sb-backup',
      title: t('sidebar.backupTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('backup', () => on.setBackup?.(p.id, e.target.value === 'none' ? null : e.target.value)),
    },
    opt('none', t('sidebar.backupNone')), opt('auto', t('sidebar.backupAuto')),
    ...accounts.filter((a) => a.id !== p.accountId || a.id === now).map((a) => opt(a.id, labelOf(a))));
    return control(p, 'backup', t('sidebar.backup'), sel);
  }

  // v3.111 the model to continue with when no account has quota for the project's own model: the default (the next
  // model below in the app's ordered list, the versioned ids of the project's account), None (wait) or one model.
  function limitModelSelect(p) {
    if (engineOfRow(p) !== 'claude') return null;
    const models = claudeVersionChoices(claudeModels[p.accountId || 'default'], p.limitModel);
    const now = p.limitModel === 'none' || models.some((c) => c.value === p.limitModel) ? p.limitModel : 'default';
    const opt = (v, label) => h('option', { value: v, selected: now === v }, label);
    const sel = h('select', {
      class: 'sb-acct sb-mode sb-backup',
      title: t('sidebar.limitModelTitle'),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => queue('limitModel', () => on.setLimitModel?.(p.id, e.target.value === 'default' ? null : e.target.value)),
    },
    opt('default', t('sidebar.limitModelDefault')), opt('none', t('sidebar.limitModelNone')),
    ...models.map((c) => opt(c.value, c.label)));
    return control(p, 'limitModel', t('sidebar.limitModel'), sel);
  }

  // Delegate accounts (account delegate): other accounts whose jobs the boss may hand out via `ao-delegate`; the boss stays
  // the manager. Shown only when the engine supports it (caps.delegate: Claude boss) and another account exists.
  function delegatesControl(p) {
    if (engineOfRow(p) !== 'claude' || !cap('claude', 'delegate').ok) return null;
    const others = accounts.filter((a) => a.id !== p.accountId);
    if (!others.length) return null;
    const chosen = new Set(Array.isArray(p.delegates) ? p.delegates : []);
    const boxes = others.map((a) => {
      const box = h('input', {
        type: 'checkbox', checked: chosen.has(a.id), value: a.id,
        onchange: () => {
          if (box.checked) chosen.add(a.id); else chosen.delete(a.id);
          queue('delegates', () => on.setDelegates?.(p.id, others.map((x) => x.id).filter((id) => chosen.has(id))));
        },
      });
      return h('label', { class: 'sb-delegate' }, box, h('span', {}, labelOf(a)));
    });
    return h('div', {
      class: 'sb-acct-wrap sb-delegates', role: 'group', 'aria-label': t('sidebar.delegates'), title: t('sidebar.delegatesTitle'),
      onclick: (e) => e.stopPropagation(),
    }, h('span', { class: 'sb-acct-label' }, t('sidebar.delegates')), h('span', { class: 'sb-delegate-list' }, ...boxes));
  }

  /** On a backup after its own account's usage limit: a tag naming the account it goes back to. */
  function onBackupTag(p) {
    const home = accounts.find((a) => a.id === p.homeAccount);
    if (!home) return null;
    return h('span', { class: 'sb-tag sb-onbackup', title: t('sidebar.onBackupTitle', { home: labelOf(home) }) }, t('sidebar.onBackup', { home: labelOf(home) }));
  }

  /** Warning in the project row if its account is not logged in; clicking opens the login overlay. */
  function loginBadge(p) {
    const engine = engineOfRow(p);
    if (engine === 'opencode') { // contract v3.40: no login is normal (free models); only a missing CLI is a problem
      if (ocAuth?.state !== 'missing') return null;
      return h('span', { class: 'sb-warn', title: t('sidebar.ocMissingTitle') }, t('sidebar.ocMissing'));
    }
    if (engine !== 'claude') { // Antigravity's / Command Code's own login (v3.24, v3.30; contract v3.36)
      const auth = engine === 'agy' ? agyAuth : cmdAuth;
      if (auth?.state !== 'out') return null;
      const label = engine === 'agy' ? t('sidebar.engineAgy') : t('sidebar.engineCommandcode');
      return h('button', {
        class: 'sb-warn',
        title: t('sidebar.noLoginTitle', { label }),
        onclick: (e) => { e.stopPropagation(); if (engine === 'agy') on.agyLogin?.(); else on.cmdLogin?.(); },
      }, t('sidebar.noLogin'));
    }
    const a = accounts.find((x) => x.id === p.accountId);
    if (a?.auth?.state !== 'out') return null;
    return h('button', {
      class: 'sb-warn',
      title: t('sidebar.noLoginTitle', { label: labelOf(a) }),
      onclick: (e) => { e.stopPropagation(); on.login(a.id); },
    }, t('sidebar.noLogin'));
  }

  // ---- Settings popups ----
  let modal = null;
  function closeModal() {
    modal?.remove();
    modal = null;
    draft = null;
  }
  /** One popup at a time: a title, a body and buttons; Escape and a click on the backdrop close it. */
  function openModal(title, body, buttons, cls = '') {
    closeModal();
    const backdrop = h('div', {
      class: 'sb-modal-backdrop',
      onmousedown: (e) => { if (e.target === backdrop) closeModal(); },
      onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Escape') closeModal(); },
    },
    h('div', { class: 'sb-modal ' + cls, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'sb-modal-head' }, h('span', {}, title),
        h('button', { class: 'sb-x', title: t('sidebar.cancel'), onclick: () => closeModal() }, '×')),
      h('div', { class: 'sb-modal-body' }, body),
      h('div', { class: 'sb-modal-foot' }, buttons)));
    modal = backdrop;
    document.body.append(backdrop);
    backdrop.querySelector('select, input, button.primary')?.focus();
  }

  // ---- Bundled skill packs (contract v3.45) ----
  /** "MIT · 7 skills" and, for a pack that calls a paid API, that it needs the user's key. */
  const packMeta = (pk) => [pk.license, t('sidebar.skillsCount', { n: pk.skills }), pk.paidApi ? t('sidebar.skillsPaid', { api: pk.paidApi }) : '',
    pk.owned ? t('sidebar.skillsOwned') : '', pk.ownedSkills?.length ? t('sidebar.skillsOwnedSome', { list: pk.ownedSkills.join(', ') }) : '']
    .filter(Boolean).join(' · ');
  const packDesc = (pk) => t(`sidebar.skillPack.${pk.id}`);
  const isManager = (p) => (typeof p.manager === 'boolean' ? p.manager : managerBox.checked);   // as P.managerOf: the project's own switch, else the app's
  /** Studio's project form: just the sub-agent control (the pack list loads after the form is drawn). */
  function projectSubagentSection(p) {
    const box = h('div', { class: 'sb-skills' });
    if (isManager(p)) on.skillPacks?.list(p.id).then((r) => { if (r) box.append(subagentSection(p, r)); });
    return box;
  }
  /**
   * The boss's sub-agent skill packs: a mode select (project: app default / same as boss / chosen packs; app-wide: same
   * as boss / chosen packs) and, for "chosen", one box per pack. Applied at once (main restarts the idle sessions it reaches).
   * @param {any} p the project, or null for the app-wide setting
   * @param {any} r the skillPacks:list result
   */
  function subagentSection(p, r) {
    const cur = p ? r.subagent?.own : r.subagent?.app;           // null | 'boss' | string[]
    const mode0 = Array.isArray(cur) ? (cur.length ? 'custom' : 'none') : cur === 'boss' ? 'boss' : p ? 'inherit' : 'boss';
    const chosen = new Set(Array.isArray(cur) ? cur : (p && cur == null ? r.subagent?.app : null) || []);
    const list = h('div', { class: 'sb-subagent-list' });
    const apply = (mode) => on.skillPacks?.setSubagent(p ? p.id : null, mode === 'custom' ? [...chosen] : mode === 'none' ? [] : mode === 'boss' ? (p ? 'boss' : null) : null);
    const draw = (mode) => {
      list.replaceChildren();
      list.hidden = mode !== 'custom';
      for (const pk of r.packs || []) {
        list.append(h('label', { class: 'sb-skill', title: packDesc(pk) }, h('span', { class: 'sb-skill-text' }, h('span', { class: 'sb-skill-name' }, pk.name)),
          h('input', { type: 'checkbox', class: 'sb-check', checked: chosen.has(pk.id), 'aria-label': pk.name,
            onchange: (e) => { if (e.target.checked) chosen.add(pk.id); else chosen.delete(pk.id); apply('custom'); } })));
      }
    };
    const opt = (v, label) => h('option', { value: v, selected: mode0 === v }, label);
    const sel = h('select', {
      class: 'sb-acct sb-mode', title: t('sidebar.subagentPacksHint'), onclick: (e) => e.stopPropagation(),
      onchange: (e) => { draw(e.target.value); apply(e.target.value); },
    }, ...(p ? [opt('inherit', t('sidebar.subagentInherit'))] : []), opt('boss', t('sidebar.subagentBoss')), opt('none', t('sidebar.subagentNone')), opt('custom', t('sidebar.subagentCustom')));
    draw(mode0);
    const row = p ? control(p, 'skillPacks', t('sidebar.subagentPacks'), sel) : h('label', { class: 'sb-acct-wrap', title: t('sidebar.subagentPacksHint') }, h('span', null, t('sidebar.subagentPacks')), sel);
    return h('div', { class: 'sb-subagent' }, row, list);
  }
  /** The global Skills section: one row per pack (name, description, licence, skill count) with its on/off box. */
  function skillsSection() {
    const box = h('div', { class: 'sb-skills' }, h('div', { class: 'sb-skills-head' }, t('sidebar.skills')),
      h('div', { class: 'sb-skills-hint' }, t('sidebar.skillsHint')));
    on.skillPacks?.list(null).then((r) => {
      if (r) box.append(subagentSection(null, r));
      for (const pk of r?.packs || []) {
        const check = h('input', {
          type: 'checkbox', class: 'sb-check', checked: pk.on, 'aria-label': pk.name,
          onchange: async (e) => { const res = await on.skillPacks?.set(pk.id, e.target.checked); if (!res) e.target.checked = !e.target.checked; },
        });
        box.append(h('label', { class: 'sb-skill', title: `${pk.repo} @ ${pk.sha}` },
          h('span', { class: 'sb-skill-text' }, h('span', { class: 'sb-skill-name' }, pk.name),
            h('span', { class: 'sb-skill-desc' }, packDesc(pk)), h('span', { class: 'sb-skill-meta' }, packMeta(pk))),
          check));
      }
    });
    return box;
  }
  /** The project's popup part: per pack Default (the global state) / On / Off; disabled for engines other than Claude Code. */
  function projectSkillsSection(p) {
    const box = h('div', { class: 'sb-skills' }, h('div', { class: 'sb-skills-head' }, t('sidebar.skills')));
    const picks = {}; // every changed pack of this popup, applied by Save in one call (one restart)
    on.skillPacks?.list(p.id).then((r) => {
      if (r && isManager(p)) box.append(subagentSection(p, r));
      for (const pk of r?.packs || []) {
        const opt = (v, label) => h('option', { value: v, selected: pk.project === v }, label);
        const sel = h('select', {
          class: 'sb-acct sb-mode', title: `${packDesc(pk)} (${packMeta(pk)})`,
          onclick: (e) => e.stopPropagation(),
          onchange: (e) => { picks[pk.id] = e.target.value; queue('skillPacks', () => on.skillPacks?.setProject(p.id, { ...picks })); },
        },
        opt('inherit', t('sidebar.skillPackInherit', { state: pk.on ? t('sidebar.skillPackOn') : t('sidebar.skillPackOff') })),
        opt('on', t('sidebar.skillPackOn')), opt('off', t('sidebar.skillPackOff')));
        box.append(control(p, 'skillPacks', pk.name, sel));
      }
    });
    return box;
  }

  /**
   * v3.82 The tools (MCP servers added in Agent Office) this project's sessions get: one box per server; a server for
   * every project is ticked and fixed; one that reaches only this project can't be unticked here (remove it in the
   * MCP panel). Save applies the changes (each server's new project list).
   */
  function projectToolsSection(p) {
    const box = h('div', { class: 'sb-skills sb-tools' }, h('div', { class: 'sb-skills-head' }, t('sidebar.tools')));
    on.mcp?.apps?.().then((r) => {
      const list = r?.servers || [];
      if (!list.length) { box.append(h('div', { class: 'sb-note' }, t('sidebar.toolsNone'))); return; }
      for (const sv of list) {
        const ids = sv.scope === 'all' ? [] : Array.isArray(sv.scope) ? sv.scope : [sv.scope];
        const mine = sv.scope === 'all' || ids.includes(p.id);
        const only = ids.length === 1 && ids[0] === p.id;
        const cb = h('input', {
          type: 'checkbox', checked: mine, disabled: sv.scope === 'all' || only,
          onchange: (e) => {
            const next = e.target.checked ? [...new Set([...ids, p.id])] : ids.filter((x) => x !== p.id);
            queue(`tool:${sv.id}`, () => on.mcp?.scope?.(sv.id, next));
          },
        });
        const note = sv.scope === 'all' ? t('sidebar.toolsAll') : only ? t('sidebar.toolsOnly') : ids.length > 1 ? t('sidebar.mcpScopeSome', { n: ids.length }) : '';
        box.append(h('label', { class: 'sb-tool', title: note || sv.host || '' }, cb, h('span', { class: 'sb-tool-name' }, sv.name), h('span', { class: 'sb-tool-note' }, [sv.host, note].filter(Boolean).join(' · '))));
      }
    });
    return box;
  }

  /** Folder row of the project's settings: the path, and "Change folder…" (a missing folder is flagged). */
  function folderControl(p) {
    const gone = dirGone.has(p.id);
    const msg = h('div', { class: 'sb-hint' });
    const path = h('div', { class: 'sb-hint', title: p.dir }, gone ? `${t('sidebar.folderMissing')} ${p.dir}` : p.dir);
    const btn = h('button', {
      class: 'sb-btn', onclick: async (e) => {
        e.stopPropagation();
        const r = await on.relinkFolder?.(p.id);
        if (r && !r.ok && !r.canceled) msg.textContent = t(`sidebar.folderErr.${r.error}`);
        else if (r?.ok) { msg.textContent = ''; path.textContent = r.dir; path.title = r.dir; closeModal(); }   // show the new path at once
      },
    }, t('sidebar.changeFolder'));
    return h('div', { class: 'sb-field' }, path, btn, msg);
  }

  /** The project's popup (contract v3.42): every per-project setting; Save applies what changed. */
  function openProjectSettings(p) {
    const map = new Map();
    badFields.clear();
    const body = [
      folderControl(p), groupInput(p), accountSelect(p), managerSelect(p), chromeSelect(p), bossModelSelect(p), agentModelSelect(p), projectFilesToggle(p), parallelToggle(p),
      economySelect(p), budgetControl(p), contextCapSelect(p), savingsSelect(p), autoApproveToggle(p), skipPermissionsToggle(p), autoDevelopToggle(p), shareMcpToggle(p), mcpOnlyControl(p), backupSelect(p), limitModelSelect(p), delegatesControl(p), projectSkillsSection(p), projectToolsSection(p),
    ];
    const save = h('button', {
      class: 'sb-btn primary', onclick: async () => {
        const pending = new Map(map);
        closeModal();
        await applyDraft(pending);
      },
    }, t('sidebar.save'));
    saveButton = save;
    openModal(`${t('sidebar.projectSettings')} · ${p.name}`, body,
      [h('button', { class: 'sb-btn', onclick: () => closeModal() }, t('sidebar.cancel')), save]);
    draft = map; // after openModal (its closeModal clears the previous draft); controls read it when they change
  }

  /** The MCP panel (contract v3.44): the active project's servers, read-only ones labelled with where they come from.
   *  Main sends names, transport, source and host only (never a URL path, header or token). */
  async function renderMcp(force = false) {
    const p = projects.find((x) => x.id === activeId);
    const key = JSON.stringify([activeId, p ? engineOfRow(p) : null, p?.accountId]);
    if (!force && key === mcpKey) return;
    mcpKey = key;
    const r = p ? await on.mcp?.list(p.id) : null;
    if (mcpKey !== key) return; // the active project changed meanwhile
    const list = r?.servers || [];
    const gate = p ? cap(engineOfRow(p), 'appMcp') : { ok: true };
    mcpNote.hidden = gate.ok;
    mcpNote.textContent = gate.ok ? '' : t('sidebar.na.claudeOnlyMcp');
    const where = (s) => [
      t(`sidebar.mcpSrc.${s.source}`) + (s.source === 'app' ? ` · ${s.away ? t('sidebar.mcpAway', { folder: s.folder || '' }) : s.scope === 'all' ? t('sidebar.mcpScopeAll') : s.scope === 'projects' ? t('sidebar.mcpScopeSome', { n: s.projects || 2 }) : t('sidebar.mcpScopeOne')}` : ''),
      s.host || '',
    ].filter(Boolean).join(' · ');
    const hint = (s) => [
      s.readOnly && !s.where ? t(s.source === 'otherAccount' ? 'sidebar.mcpReadOnlyAccount' : 'sidebar.mcpReadOnly') : null,
      s.source === 'project' && s.approved === false ? t('sidebar.mcpUnapproved') : null,
      s.shadowed ? t('sidebar.mcpShadowed') : null,
      s.bossShadowed ? t('sidebar.mcpBossShadowed') : null,
      s.away ? t('sidebar.mcpAwayHint', { folder: s.folder || '' }) : null,
      s.source === 'app' && !s.away && !gate.ok ? t('sidebar.na.claudeOnlyMcp') : null,
    ].filter(Boolean).join('\n');
    // laid out like a project row (.sb-proj grid): dot, name, buttons; transport and source on the line below.
    // The dot is lit when the server reaches the session (not shadowed, not handed off, not waiting for approval).
    const reaches = (s) => !s.shadowed && !s.away && !(s.source === 'project' && s.approved === false);
    mcpList.replaceChildren(...list.map((s) => h('li', { class: 'sb-proj sb-mcp-row' + (s.shadowed ? ' shadowed' : '') + (s.away ? ' away' : '') + (s.readOnly ? ' ro' : ''), title: hint(s) || null },
      h('span', { class: 'sb-dot' + (reaches(s) ? ' live' : '') }),
      h('span', { class: 'sb-name' }, s.name),
      h('span', { class: 'sb-icons' },
      (s.readOnly && !s.where && !s.originId) || s.away ? null : h('button', {
        class: 'sb-x sb-edit',
        title: s.originId ? t('sidebar.mcpEditOrigin', { project: projects.find((x) => x.id === s.originId)?.name || '' })
          : s.where ? t('sidebar.mcpEditFile', { file: t(`sidebar.mcpSrc.${s.source}`) }) : t('sidebar.mcpEdit'),
        onclick: async () => {
          // v3.69: a server in Claude Code's own files is edited in that file (values masked), another project's in
          // that project's file; one added here in state.json
          const pid = s.originId || p.id;
          const file = Boolean(s.where || s.originId);
          const r = file ? await on.mcp?.getFile(pid, s.originId ? 'origin' : s.where, s.name) : await on.mcp?.get(s.id);
          // the file named in the form: the row's own label, or for another project's row the file it lives in there
          const source = s.originId ? String(r?.server?.where || '').replace(/^default-/, '') : s.source;
          if (r?.ok) openMcpForm(file ? { ...r.server, projectId: pid, source } : r.server);
          else { alert(t('sidebar.mcpError.unknown')); renderMcp(true); }
        },
      }, '✎'),
      s.readOnly ? null : h('button', {
        class: 'sb-x', title: t('sidebar.mcpRemove'),
        onclick: async () => {
          if (!confirm(t('sidebar.mcpRemoveConfirm', { name: s.name }))) return;
          const r = await on.mcp?.remove(s.id);
          if (!r?.ok) alert(t('sidebar.mcpRemoveFailed', { name: s.name }));
          renderMcp(true);
        },
      }, '×')),
      h('div', { class: 'sb-meta' },
        h('span', { class: 'sb-tag sb-mcp-type' }, String(s.type).toUpperCase()), // not CSS uppercase: with lang tr, stdio → STDİO
        h('span', { class: 'sb-stats sb-mcp-src' }, where(s))))));
    if (!list.length) mcpList.append(h('li', { class: 'sb-empty' }, p ? t('sidebar.mcpNone') : t('sidebar.mcpNoProject')));
    // live servers from the session's own init message: name and status only
    const live = Array.isArray(r?.live) ? r.live : [];
    mcpLiveNote.hidden = !r?.liveStale;
    mcpLiveNote.textContent = r?.liveStale ? t('sidebar.mcpLiveRestart') : '';
    mcpLive.replaceChildren(...(live.length ? [h('li', { class: 'sb-empty' }, t('sidebar.mcpLiveHead'))] : []), ...live.map((s) => h('li', { class: 'sb-proj sb-mcp-row ro', title: s.connector ? t('sidebar.mcpLiveConnector') : null },
      h('span', { class: 'sb-dot' + (s.status === 'connected' ? ' live' : '') }),
      h('span', { class: 'sb-name' }, s.name),
      h('div', { class: 'sb-meta' }, h('span', { class: 'sb-tag sb-mcp-type' }, t(`sidebar.mcpLiveStatus.${s.status}`))))));
  }

  /**
   * Add an MCP server: remote (HTTP/SSE, v3.44) or a local command (stdio); a remote token goes to main only (stored
   * encrypted there). With `edit` (v3.69, from mcp:get) the same form edits an app-added server: filled with its fields
   * but never its token; a blank token keeps the stored one, "remove the saved token" clears it.
   */
  /** v3.84 servers the add form can fill in with one click (remote, signed in with the service's own OAuth). */
  const MCP_PRESETS = [{ id: 'canva', label: 'Canva', name: 'canva', url: 'https://mcp.canva.com/mcp', type: 'http' }];
  function openMcpForm(edit = null) {
    const field = (label, input, hint) => h('label', { class: 'sb-field' }, h('span', { class: 'sb-field-label' }, label), input, hint ? h('span', { class: 'sb-field-hint' }, hint) : null);
    // v3.69 a server in Claude Code's own files (edit.where): no token or scope; headers and env with masked values
    const inFile = Boolean(edit?.where);
    const stdioEdit = edit?.type === 'stdio';
    const kind = h('select', {}, h('option', { value: 'remote' }, t('sidebar.mcpKindRemote')), h('option', { value: 'stdio', selected: stdioEdit }, t('sidebar.mcpKindStdio')));
    const name = h('input', { maxLength: inFile ? 64 : 48, placeholder: t('sidebar.mcpNamePh'), value: edit?.name || '' });
    const url = h('input', { type: 'url', placeholder: edit?.urlHidden ? t('sidebar.mcpUrlKept') : 'https://…', spellcheck: false, value: edit?.url || '' });
    const type = h('select', {}, h('option', { value: 'http' }, 'HTTP'), h('option', { value: 'sse', selected: edit?.type === 'sse' }, 'SSE'));
    const token = h('input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: edit?.hasToken ? t('sidebar.mcpTokenKeep') : t('sidebar.mcpTokenPh') });
    const clearToken = h('input', { type: 'checkbox', class: 'sb-check', onchange: () => { token.disabled = clearToken.checked; } });
    const command = h('input', { placeholder: t('sidebar.mcpCommandPh'), spellcheck: false, value: edit?.command || '' });
    const args = h('textarea', { rows: 3, placeholder: t('sidebar.mcpArgsPh'), spellcheck: false });
    args.value = (edit?.args || []).join('\n');
    const env = h('textarea', { rows: 3, placeholder: t('sidebar.mcpEnvPh'), spellcheck: false });
    env.value = Object.entries(edit?.env || {}).map(([k, v]) => `${k}=${v}`).join('\n');
    const headers = h('textarea', { rows: 3, placeholder: t('sidebar.mcpHeadersPh'), spellcheck: false });
    headers.value = Object.entries(edit?.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
    // v3.82 which projects it reaches: every project, or the ones ticked (one or more)
    const scopeOf = edit ? edit.scope : activeId;
    const picked = new Set(scopeOf === 'all' ? [] : Array.isArray(scopeOf) ? scopeOf : [scopeOf]);
    const allBox = h('input', { type: 'checkbox', checked: scopeOf === 'all', onchange: () => { for (const b of projBoxes) b.disabled = allBox.checked; } });
    const projBoxes = projects.map((p) => h('input', { type: 'checkbox', value: p.id, checked: picked.has(p.id), disabled: scopeOf === 'all' }));
    const scope = h('div', { class: 'sb-scope' },
      h('label', { class: 'sb-scope-all' }, allBox, ' ', t('sidebar.mcpScopeAll')),
      h('div', { class: 'sb-scope-list' }, ...projects.map((p, i) => h('label', {}, projBoxes[i], ' ', p.name))));
    const scopeValue = () => (allBox.checked ? 'all' : projBoxes.filter((b) => b.checked).map((b) => b.value));
    const err = h('div', { class: 'sb-note warn', hidden: true });
    const remoteFields = [
      field(t('sidebar.mcpUrl'), url, edit?.urlHidden ? t('sidebar.mcpUrlKeptHint') : t('sidebar.mcpUrlHint')),
      field(t('sidebar.mcpType'), type),
      inFile ? field(t('sidebar.mcpHeaders'), headers, t('sidebar.mcpMaskedHint')) : field(t('sidebar.mcpToken'), token, t('sidebar.mcpTokenHint')),
      !inFile && edit?.hasToken ? h('label', { class: 'sb-botcolor sb-langrow' }, h('span', {}, t('sidebar.mcpTokenClear')), clearToken) : null,
    ].filter(Boolean);
    const stdioFields = [
      field(t('sidebar.mcpCommand'), command, t('sidebar.mcpCommandHint')),
      field(t('sidebar.mcpArgs'), args, t('sidebar.mcpArgsHint')),
      field(t('sidebar.mcpEnv'), env, inFile ? t('sidebar.mcpMaskedHint') : t('sidebar.mcpEnvHint')),
    ];
    const syncKind = () => {
      const stdio = kind.value === 'stdio';
      for (const f of remoteFields) f.hidden = stdio;
      for (const f of stdioFields) f.hidden = !stdio;
    };
    kind.onchange = syncKind;
    syncKind();
    // v3.84 ready-made servers: one click fills the form; the service's own sign-in (OAuth) happens in the session
    const presetNote = h('div', { class: 'sb-note', hidden: true });
    const presetRow = edit ? null : h('div', { class: 'sb-mcp-presets' }, h('span', { class: 'sb-field-label' }, t('sidebar.mcpPresets')),
      ...MCP_PRESETS.map((pr) => h('button', {
        class: 'sb-btn', onclick: (e) => {
          e.preventDefault();
          kind.value = 'remote'; syncKind();
          name.value = pr.name; url.value = pr.url; type.value = pr.type; token.value = '';
          presetNote.textContent = t(`sidebar.mcpPresetNote.${pr.id}`);
          presetNote.hidden = false;
        },
      }, pr.label)));
    const parseArgs = () => args.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const parseEnv = () => {
      const out = {};
      for (const line of env.value.split('\n')) {
        const i = line.indexOf('=');
        if (i < 0) continue;
        const key = line.slice(0, i).trim();
        if (key) out[key] = line.slice(i + 1).trim();
      }
      return out;
    };
    const parseHeaders = () => {
      const out = {};
      for (const line of headers.value.split('\n')) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const key = line.slice(0, i).trim();
        if (key) out[key] = line.slice(i + 1).trim();
      }
      return out;
    };
    const save = h('button', {
      class: 'sb-btn primary',
      onclick: async () => {
        save.disabled = true;
        err.hidden = true;
        const form = kind.value === 'stdio'
          ? { name: name.value, type: 'stdio', command: command.value, args: parseArgs(), env: parseEnv(), scope: scopeValue() }
          : { name: name.value, url: url.value, type: type.value, token: clearToken.checked ? '' : token.value, scope: scopeValue(), ...(edit ? { clearToken: clearToken.checked } : {}) };
        const r = inFile
          ? await on.mcp?.updateFile(edit.projectId, edit.where, edit.name, kind.value === 'stdio' ? form : { name: name.value, url: url.value, type: type.value, headers: parseHeaders() })
          : edit ? await on.mcp?.update(edit.id, form) : await on.mcp?.add(form);
        if (r?.ok) { closeModal(); renderMcp(true); return; }
        save.disabled = false;
        const code = { 'name-used': 'nameUsed', 'url-http': 'urlHttp', 'url-secret': 'urlSecret' }[r?.error] || r?.error || 'failed';
        err.textContent = t(`sidebar.mcpError.${edit && ['failed', 'token', 'read', 'write'].includes(code) ? 'editFailed' : code}`);
        err.hidden = false;
      },
    }, t('sidebar.save'));
    openModal(edit ? t('sidebar.mcpEditTitle', { name: edit.name }) : t('sidebar.mcpAddTitle'), [
      presetRow, presetNote,
      inFile ? h('div', { class: 'sb-note' }, t(edit.where === 'project' ? 'sidebar.mcpFileNoteProject' : 'sidebar.mcpFileNote', { file: t(`sidebar.mcpSrc.${edit.where === 'default-user' ? 'user' : edit.where === 'default-local' ? 'local' : edit.source}`) })) : null,
      field(t('sidebar.mcpKind'), kind),
      field(t('sidebar.mcpName'), name),
      ...remoteFields,
      ...stdioFields,
      inFile ? null : field(t('sidebar.mcpScope'), scope, t('sidebar.mcpScopeHint')),
      err,
    ], [h('button', { class: 'sb-btn', onclick: () => closeModal() }, t('sidebar.cancel')), save], 'sb-modal-form');
  }

  /** v3.83 the TEAM panel: shown only with team mode on; one card per member, department headers when any. */
  function renderTeam() {
    const panelEl = el.querySelector('#sb-panel-team');
    if (panelEl) panelEl.hidden = !team.teamMode;
    teamBox.checked = team.teamMode;
    if (!team.teamMode) return;
    teamList.replaceChildren(...teamRows({ h, t, lang: locale(), staff: team.staff, presets: team.presets, projects, accounts, labelOf, onEdit: (m) => editMember(m), scopeProject: showAllTeam ? undefined : activeId || '', onAll: () => { if (!on.team?.openAll?.()) { showAllTeam = true; renderTeam(); } }, desks, onDesk: (pid, sid) => on.team?.openDesk(pid, sid), onPersonal: (sid) => on.team?.openPersonal?.(sid) }));
  }
  const listPacks = () => Promise.resolve(on.skillPacks?.list(null)).then((r) => r?.packs || []);
  /**
   * v3.88 a member's personal workspace is not in the PROJECTS list, so its session settings are edited in the member's
   * popup: the project popup's own controls and save calls, collected as a draft and applied when the member is saved.
   * Only what a desk's session reads (model, agent model, context cap, savings, the two permission switches). Before
   * the workspace exists only the two switches are offered; main keeps them on the member ('personal:<staff id>').
   */
  function personalSettings(m) {
    const map = new Map();
    const own = m ? projects.find((p) => p.staffOwner === m.id) : null;
    const p = own || { id: '', name: '', engine: 'claude', ...(m?.personal || {}) };
    const controls = (own
      ? [bossModelSelect(p), agentModelSelect(p), contextCapSelect(p), savingsSelect(p), autoApproveToggle(p), skipPermissionsToggle(p)]
      : [autoApproveToggle(p), skipPermissionsToggle(p)]).filter(Boolean);
    return {
      map, exists: Boolean(own), controls,
      apply: async (memberId) => {
        if (!own) p.id = `personal:${memberId}`;
        for (const fn of map.values()) { try { await fn(); } catch (e) { console.error(e); } }
      },
    };
  }
  function editMember(m, initialPreset = '', cls = '') {
    const personal = personalSettings(m);
    badFields.clear();   // the member popup's own Save guards the custom model field (not a project popup's button)
    openMemberEditor({
      bindSave: (btn) => { saveButton = btn; syncSave(); }, hasBadFields: () => badFields.size > 0, reload: () => on.team?.reload?.(),
      h, t, lang: locale(), member: m, staff: team.staff, presets: team.presets, projects, accounts, labelOf, closeModal, personal,
      defaultProject: m ? '' : projects.some((p) => p.id === activeId && !p.hq && !p.staffOwner) ? activeId : '',
      openModal: (title, body, buttons, c2 = '') => { openModal(title, body, buttons, [c2, cls].filter(Boolean).join(' ')); draft = personal.map; },   // after openModal: its closeModal clears the previous draft
      save: (form) => on.team?.save(form), remove: (id) => on.team?.remove(id),
      listPacks, listTools: () => Promise.resolve(on.team?.tools?.() || []), openWizard: () => openWizard(),
      removeRole: (id) => on.team?.removeRole(id), initialPreset, mailAccounts: mail ? mail.accounts() : [],
    });
  }
  /**
   * v3.84 the role wizard; a saved role can go straight to a new member's popup (the list is reloaded first).
   * v3.124 Studio passes { studio: true, addMember }: the wizard as Studio's chat sheet, then Studio's hire sheet.
   * @param {{ studio?: boolean, addMember?: (roleId: string, role?: any) => void }} [opts]
   */
  function openWizard(opts = {}) {
    openRoleWizard({
      h, t, lang: locale(), openModal, closeModal, listPacks,
      ask: (req) => Promise.resolve(on.team?.wizard(req)), saveRole: (form) => Promise.resolve(on.team?.saveRole(form)),
      addMember: opts.addMember || ((roleId) => editMember(null, roleId)), studio: opts.studio === true,
    });
  }

  /** The global popup (contract v3.42): the rows that used to sit under ACCOUNTS; each change applies at once. */
  // v3.122 each row by its key in the settings model (src/settings-model.mjs); Studio's Settings page drives the same controls
  const officeRows = { resume: resumeRow, resumeWork: resumeWorkRow, manager: managerRow, chrome: chromeRow, team: teamRow, shareMcp: shareMcpRow, fullAccessDefault: fullAccessDefaultRow, reloadMcp: reloadMcpRow, fallback: fallbackRow, sleep: sleepRow, economy: economyRow, keepAwake: keepAwakeRow, lang: langRow, look: lookRow, mode: modeRow, office3d: office3dRow, experience: experienceRow, chatView: chatViewRow, theme: themeRow, bot: botRow };
  /** @type {Record<string, [HTMLElement, HTMLInputElement | HTMLSelectElement]>} each row's label and its control */
  const officeControls = { resume: [resumeLabel, resumeBox], resumeWork: [resumeWorkLabel, resumeWorkBox], manager: [managerLabel, managerBox], chrome: [chromeLabel, chromeBox], team: [teamLabel, teamBox], shareMcp: [shareMcpLabel, shareMcpBox], fullAccessDefault: [fullAccessDefaultLabel, fullAccessDefaultBox], reloadMcp: [reloadMcpLabel, reloadMcpBox], fallback: [fallbackLabel, fallbackBox], sleep: [sleepLabel, sleepSelect], economy: [economyLabel, economyBox], keepAwake: [keepAwakeLabel, keepAwakeSelect], lang: [langLabel, langSelect], look: [lookLabel, lookSelect], mode: [modeLabel, modeSelect], office3d: [office3dLabel, office3dBox], experience: [experienceLabel, experienceSelect], chatView: [chatViewLabel, chatViewBox], theme: [themeLabel, themeSelect], bot: [botLabel, botInput] };
  function openSettings() {
    openModal(t('sidebar.settings'),
      [...OFFICE_ORDER.flatMap((k) => (k === 'voice' ? voiceSettingsRows() : k === 'skills' ? [skillsSection()] : [officeRows[k]])), awayRow({ el: h, t, variant: 'office' }), icloudSection({ h, t, api: window.agentOffice.icloud, modal: { open: openModal, close: closeModal } }), aboutRow],   // v3.123 About last
      [h('button', { class: 'sb-btn primary', onclick: () => closeModal() }, t('sidebar.close'))], 'sb-modal-global');
    aboutLabel.textContent = t('sidebar.about', { version: on.appVersion?.() || '' });
  }

  /** @type {Set<string>} */
  const closedGroups = (() => { try { return new Set(JSON.parse(localStorage.getItem('ao.closedGroups') || '[]')); } catch { return new Set(); } })();
  const saveClosedGroups = () => { try { localStorage.setItem('ao.closedGroups', JSON.stringify([...closedGroups])); } catch { /* storage off */ } };
  /** @type {{ draft?: string, start?: number, end?: number }} */
  let renameDraft = {};   // the open name box's text and caret, kept across redraws
  /** @type {string} */
  let renamingId = '';   // v3.200 the project whose name box is open (classic right-click → Rename)
  function nameBox(p) {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      renamingId = '';
      renameDraft = {};
      const v = input.value.trim();
      if (ok && v && v !== p.name) on.renameProject?.(p.id, v);
      renderProjects();
    };
    const input = h('input', {
      class: 'sb-input sb-rename', value: p.name, maxLength: 80, 'aria-label': t('sidebar.rename'),
      onclick: (e) => e.stopPropagation(),
    });
    guardNameInput(input, { finish, state: renameDraft });
    return input;
  }
  function renderProjects() {
    const rowOf = (p, i) => {
      const s = stats.get(p.name);
      const live = status.get(p.id);
      const sleeping = !live && asleep.has(p.id);
      const claude = engineOfRow(p) === 'claude'; // every engine shows every control; some disabled (contract v3.36)
      const dotTitle = !claude ? (p.engine === 'commandcode'
        ? (live ? t('sidebar.cmdRunning') : sleeping ? t('sidebar.cmdAsleep') : t('sidebar.cmdStopped'))
        : p.engine === 'opencode'
          ? (live ? t('sidebar.ocRunning') : sleeping ? t('sidebar.ocAsleep') : t('sidebar.ocStopped'))
          : live ? t('sidebar.agyRunning') : sleeping ? t('sidebar.agyAsleep') : t('sidebar.agyStopped'))
        : live ? t('sidebar.claudeRunning') : sleeping ? t('sidebar.claudeAsleep') : t('sidebar.claudeStopped');
      return h('li', {
        class: 'sb-proj' + (p.id === activeId ? ' active' : '') + (dirGone.has(p.id) ? ' dir-missing' : ''),
        'data-id': p.id,
        title: (dirGone.has(p.id) ? `${t('sidebar.folderMissing')}\n` : '') + p.dir + (i < 9 ? `\n${modLabel}${i + 1}` : ''),
        onclick: () => on.select(p.id),
        oncontextmenu: (e) => { e.preventDefault(); on.projectMenu?.(p); },
      },
        h('span', { class: 'sb-dot' + (live ? ' live' : sleeping ? ' asleep' : ''), title: dotTitle }),
        renamingId === p.id ? nameBox(p) : h('span', { class: 'sb-name' }, p.name),
        h('span', { class: 'sb-icons' },
          attn.get(p.id) === 'permission'
            ? h('span', { class: 'sb-attn permission', title: t('sidebar.attnPermission') }, '✋')
            : attn.get(p.id) === 'done' ? h('span', { class: 'sb-attn done', title: t('sidebar.attnDone') }, '●') : null,
          h('span', { class: 'sb-boss', hidden: !isBossHere(s), title: t('sidebar.bossBusy') }, '★'),
          h('button', { class: 'sb-x sb-folder', title: t('sidebar.openFolderTitle', { dir: p.dir }), 'aria-label': t('sidebar.openFolder'), onclick: (e) => { e.stopPropagation(); on.openFolder?.(p); } }, '📁'),
          h('button', {
            class: 'sb-x sb-gear', title: t('sidebar.projectSettingsTitle'), 'aria-label': t('sidebar.projectSettings'),
            onclick: (e) => { e.stopPropagation(); openProjectSettings(p); },
          }, '⚙'),
          h('button', {
            class: 'sb-x', title: t('sidebar.removeFromList'),
            onclick: (e) => { e.stopPropagation(); on.removeProject(p); },
          }, '×')),
        h('div', { class: 'sb-meta' },
          claude ? onBackupTag(p) : null,
          loginBadge(p),
          engineTag(p),
          unpushed.has(p.id) ? h('span', { class: 'sb-unpushed', title: t('sidebar.unpushedTitle', { n: unpushed.get(p.id) > 999 ? '999+' : String(unpushed.get(p.id)) }) }, t('sidebar.unpushed', { n: unpushed.get(p.id) > 999 ? '999+' : String(unpushed.get(p.id)) })) : null,
          h('span', { class: 'sb-stats', title: statsText(s) }, statsText(s)),
        ),
        mcpGuardRow(p),
        h('button', {
          class: 'sb-cost', hidden: !cap(engineOfRow(p), 'cost').ok || !briefs.has(p.id), title: costTip(briefs.get(p.id)),
          onclick: (e) => { e.stopPropagation(); on.openUsage?.(p); },
        }, costText(briefs.get(p.id))),
        fillBudgetBar(h('div', { class: 'sb-budget', 'data-budget': p.id }, h('i', {})), p.id),   // v3.133
      );
    };
    // v3.86 groups under headings (closed ones kept per window); members' personal workspaces are not listed
    const groups = groupProjects(projects);
    const rows = [];
    let n = 0;
    for (const g of groups) {
      const closed = Boolean(g.name) && closedGroups.has(g.name);
      if (g.name) {
        const hasActive = g.projects.some((p) => p.id === activeId);
        rows.push(h('li', {
          class: `sb-group-head${closed && hasActive ? ' has-active' : ''}`, 'data-group': g.name, title: t('sidebar.groupToggle'),
          onclick: () => { if (closedGroups.has(g.name)) closedGroups.delete(g.name); else closedGroups.add(g.name); saveClosedGroups(); renderProjects(); },
        }, h('span', { class: 'sb-group-caret' }, closed ? '▸' : '▾'), h('span', { class: 'sb-group-name' }, g.name), h('span', { class: 'sb-group-count' }, String(g.projects.length))));
      }
      for (const p of g.projects) { if (!closed) rows.push(rowOf(p, n)); n++; }
    }
    projList.replaceChildren(...rows);
    if (!n) projList.append(h('li', { class: 'sb-empty' }, t('sidebar.noProjects')));
    renderMcp();
  }

  function nameInput(initial, done) {
    let finished = false;
    const finish = (val) => { if (finished) return; finished = true; editing = null; done(val); renderAccounts(); };
    const input = h('input', {
      class: 'sb-input', value: initial, maxLength: 40, placeholder: t('sidebar.accountName'),
    });
    guardNameInput(input, { finish: (ok) => finish(ok ? input.value.trim() : '') });
    return input;
  }

  /** The account's login row: email + method or state, with Giriş yap / Çıkış yap next to it. */
  function authRow(a, isDefault) {
    const auth = a.auth;
    if (!auth?.state) return null;
    const btn = (cls, text, title, fn) => h('button', { class: 'sb-btn ' + cls, title, onclick: (e) => { e.stopPropagation(); fn(); } }, text);
    const loginBtn = () => btn('primary', t('sidebar.login'), t('sidebar.loginTitle', { label: labelOf(a) }), () => on.login(a.id));
    const signAgain = () => h('div', { class: 'sb-auth' },
      h('span', { class: 'sb-auth-text', title: t('sidebar.signInAgainTitle') }, t('sidebar.signInAgainHint')),
      btn('primary', t('sidebar.signInAgain'), t('sidebar.loginTitle', { label: labelOf(a) }), () => on.login(a.id)));
    if (a.needsSignIn && auth.state !== 'in' && auth.state !== 'checking') return signAgain();   // restored from an iCloud backup
    switch (auth.state) {
      case 'in':
        return h('div', { class: 'sb-auth' },
          h('span', { class: 'sb-auth-text sb-email', title: (auth.email || '') + (isDefault ? `\n${t('sidebar.defaultNote')}` : '') }, auth.email || t('sidebar.loggedIn')),
          auth.method ? h('span', { class: 'sb-method', title: t('sidebar.loginMethod') }, auth.method) : h('span', { class: 'sb-method' }),
          isDefault ? null : btn('', t('sidebar.logout'), t('sidebar.logoutTitle', { label: labelOf(a) }), () => on.logout(a)),
        );
      case 'checking':
        return h('div', { class: 'sb-auth' }, h('span', { class: 'sb-auth-text' }, t('sidebar.checking')));
      case 'error':
        return h('div', { class: 'sb-auth' },
          h('span', { class: 'sb-auth-text', title: auth.error || t('sidebar.unknownError') }, t('sidebar.error')),
          loginBtn());
      default:
        return h('div', { class: 'sb-auth' },
          h('span', { class: 'sb-auth-text', title: isDefault ? t('sidebar.defaultNote') : '' }, t('sidebar.notLoggedIn')),
          loginBtn());
    }
  }

  /** The account's plan quota: 5-hour and weekly usage, reset time (from the last open session). */
  function usageRows(a) {
    const u = a.usage;
    if (!u || a.auth?.state !== 'in') return null;
    const now = Date.now();
    const ago = agoText(u.updatedAt, now);
    const full = u.limited && u.limited.resetsAt > now; // v3.155: stopped at a limit that is not a 5 h/weekly window
    const row = (label, name, w, other) => {
      if (!w && !other) return null;
      const isReset = w ? w.resetsAt != null && w.resetsAt <= now : false;
      const resetsAt = w ? w.resetsAt : u.limited.resetsAt;
      const atLimit = !isReset && (w ? w.pct >= 100 : true);
      const pct = isReset ? null : w ? Math.round(w.pct) : 100;
      const when = resetsAt == null ? '' : isReset ? t('sidebar.reset') : resetText(resetsAt, now);
      const level = atLimit ? ' full' : pct == null ? '' : pct >= 90 ? ' hi' : pct >= 70 ? ' mid' : '';
      const tip = (pct == null ? name : t('sidebar.used', { name, pct }))
        + (resetsAt == null ? '' : '\n' + (isReset ? t('sidebar.wasReset') : t('sidebar.resetsAt', { when: new Date(resetsAt).toLocaleString(locale(), { weekday: 'long', hour: '2-digit', minute: '2-digit' }) })))
        + '\n' + t('sidebar.lastInfo', { ago });
      return h('div', { class: 'sb-usage' + level, title: tip },
        h('span', { class: 'sb-usage-label' }, label),
        h('span', { class: 'sb-usage-bar' }, h('span', { style: `width:${pct ?? 0}%` })),
        atLimit ? null : h('span', { class: 'sb-usage-pct' }, pct == null ? '\u2013' : t('sidebar.pct', { pct })),
        h('span', { class: 'sb-usage-when' }, atLimit ? (when ? t('sidebar.limitResets', { when }) : t('sidebar.limitFull')) : when));
    };
    const old = now - u.updatedAt > OLD_READING_MS;
    return h('div', { class: 'sb-usages' + (now - u.updatedAt > STALE_MS ? ' stale' : '') },
      row(t('sidebar.fiveHour'), t('sidebar.fiveHourName'), u.fiveHour),
      row(t('sidebar.week'), t('sidebar.weekName'), u.sevenDay),
      full && !(u.fiveHour?.pct >= 100) && !(u.sevenDay?.pct >= 100) ? row(t('sidebar.limit'), t('sidebar.limitName'), null, true) : null,
      old && !full ? h('div', { class: 'sb-usage-at' }, t('sidebar.measuredAt', { time: clock(u.updatedAt, now) })) : null);
  }

  /** "Use Default's plugins, skills and MCP servers" (default on); applies when the account's sessions start next. */
  function shareRow(a) {
    return h('label', { class: 'sb-share', title: t('sidebar.shareDefaultTitle') },
      h('input', {
        type: 'checkbox', class: 'sb-check', checked: a.shareDefault !== false,
        onchange: (e) => on.setShare?.(a.id, e.target.checked),
      }),
      h('span', {}, t('sidebar.shareDefault')));
  }

  // The official install lines (src/agy-auth.js AGY_INSTALL): shown, never run.
  const AGY_INSTALL = platform === 'win32' ? 'irm https://antigravity.google/cli/install.ps1 | iex' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
  /** Antigravity is listed when agy is installed or a project runs it (contract v3.24), or added via Add account; removed hides it unless a project runs it (v3.30). */
  const agyUsed = () => projects.some((p) => p.engine === 'agy');
  const agyShown = () => agyUsed() || showAgy === true || (showAgy !== false && Boolean(agyAuth?.installed));
  // Command Code (contract v3.30): the same rule with commandcode and engine 'commandcode'.
  const CMD_INSTALL = 'npm i -g command-code';
  const cmdUsed = () => projects.some((p) => p.engine === 'commandcode');
  const cmdShown = () => cmdUsed() || showCmd === true || (showCmd !== false && Boolean(cmdAuth?.installed));
  // OpenCode (contract v3.40): the same rule; its free models need no login, so a row without one is normal.
  const OC_INSTALL = platform === 'win32' ? 'npm i -g opencode-ai' : 'curl -fsSL https://opencode.ai/install | bash';
  const ocUsed = () => projects.some((p) => p.engine === 'opencode');
  const ocShown = () => ocUsed() || showOc === true || (showOc !== false && Boolean(ocAuth?.installed));
  const rowBtn = (cls, text, title, fn) => h('button', { class: 'sb-btn ' + cls, title, onclick: (e) => { e.stopPropagation(); fn(); } }, text);
  /** × on an engine row: hides it (no log out); not while a project runs that engine. */
  const hideBtn = (used, fn) => (used ? null : h('button', { class: 'sb-x', title: t('sidebar.hideEngineRow'), onclick: () => fn() }, '×'));

  /** Antigravity's single login (contract v3.24): its state with Giriş yap / Çıkış yap, or how to install agy. */
  function agyRow() {
    if (!agyShown()) return null;
    const state = agyAuth?.state || 'checking';
    const btn = (cls, text, title, fn) => h('button', { class: 'sb-btn ' + cls, title, onclick: (e) => { e.stopPropagation(); fn(); } }, text);
    const loginBtn = () => btn('primary', t('sidebar.login'), t('sidebar.agyLoginTitle'), () => on.agyLogin?.());
    const logoutBtn = () => btn('', t('sidebar.logout'), t('sidebar.agyLogoutTitle'), () => on.agyLogout?.());
    const text = (s, title = '') => h('span', { class: 'sb-auth-text' + (state === 'in' ? ' sb-email' : ''), title }, s);
    let auth;
    if (state === 'missing') {
      auth = h('div', { class: 'sb-auth sb-agy-missing' }, text(t('sidebar.agyMissing'), t('sidebar.agyMissingTitle')),
        rowBtn('', t('sidebar.checkAgain'), t('sidebar.checkAgainTitle'), () => on.agyRefresh?.()),
        h('code', { class: 'sb-agy-install', title: t('sidebar.agyInstallTitle') }, AGY_INSTALL));
    } else if (state === 'in') {
      const key = agyAuth.method === 'apikey' || agyAuth.method === 'adc';
      auth = h('div', { class: 'sb-auth' },
        text(agyAuth.email || t(agyAuth.method === 'apikey' ? 'sidebar.agyApiKey' : agyAuth.method === 'adc' ? 'sidebar.agyAdc' : 'sidebar.loggedIn'),
          key ? t('sidebar.agyKeyNote') : agyAuth.email || ''),
        h('span', { class: 'sb-method', title: t('sidebar.loginMethod') }, agyAuth.method === 'google' ? 'Google' : ''),
        key ? null : logoutBtn());
    } else if (state === 'out') {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.notLoggedIn')), loginBtn());
    } else if (state === 'unknown') {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.agyUnknown'), t('sidebar.agyUnknownTitle')), loginBtn(), logoutBtn());
    } else {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.checking')));
    }
    return h('li', { class: `sb-acc sb-agy auth-${state}`, 'data-id': 'agy' },
      h('div', { class: 'sb-acc-top', title: t('sidebar.agyTitle') },
        h('span', { class: 'sb-adot', title: hasText(`sidebar.authDot.${state}`) ? t(`sidebar.authDot.${state}`) : '' }),
        h('span', { class: 'sb-name' }, 'Antigravity'),
        h('span', { class: 'sb-tag' }, 'agy'),
        h('button', { class: 'sb-x', title: t('sidebar.refreshAuth'), disabled: state === 'checking', onclick: () => on.agyRefresh?.() }, '↻'),
        hideBtn(agyUsed(), () => on.hideAgy?.()),
      ),
      auth);
  }

  /** Command Code's single login (contract v3.30): logged in = ~/.commandcode/auth.json exists; Giriş yap runs `commandcode login`. */
  function cmdRow() {
    if (!cmdShown()) return null;
    const state = cmdAuth?.state || 'checking';
    const text = (s, title = '') => h('span', { class: 'sb-auth-text', title }, s);
    let auth;
    if (state === 'missing') {
      auth = h('div', { class: 'sb-auth sb-agy-missing' }, text(t('sidebar.cmdMissing'), t('sidebar.cmdMissingTitle')),
        rowBtn('', t('sidebar.checkAgain'), t('sidebar.checkAgainTitle'), () => on.cmdRefresh?.()),
        h('code', { class: 'sb-agy-install', title: t('sidebar.cmdInstallTitle') }, CMD_INSTALL));
    } else if (state === 'in') {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.loggedIn'), t('sidebar.cmdInTitle')));
    } else if (state === 'out') {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.notLoggedIn')),
        rowBtn('primary', t('sidebar.login'), t('sidebar.cmdLoginTitle'), () => on.cmdLogin?.()));
    } else {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.checking')));
    }
    return h('li', { class: `sb-acc sb-agy sb-cmd auth-${state}`, 'data-id': 'cmd' },
      h('div', { class: 'sb-acc-top', title: t('sidebar.cmdTitle') },
        h('span', { class: 'sb-adot', title: hasText(`sidebar.authDot.${state}`) ? t(`sidebar.authDot.${state}`) : '' }),
        h('span', { class: 'sb-name' }, 'Command Code'),
        h('span', { class: 'sb-tag' }, 'cmd'),
        h('button', { class: 'sb-x', title: t('sidebar.refreshAuth'), disabled: state === 'checking', onclick: () => on.cmdRefresh?.() }, '↻'),
        hideBtn(cmdUsed(), () => on.hideCmd?.()),
      ),
      auth);
  }

  /** OpenCode's logins (contract v3.40): the providers it is logged in to, with Giriş yap / Çıkış yap; or that
   *  the free models work without any login. v1: Giriş yap opens the login chooser (normal device code vs one
   *  provider); v2.x has one login (`opencode auth login opencode`), so it starts right away. */
  function ocRow() {
    const toggle = (e) => { e.stopPropagation(); ocLoginMenu = !ocLoginMenu; renderAccounts(); acctList.querySelector('.sb-oc-menu')?.scrollIntoView?.({ block: 'nearest' }); };
    if (!ocShown()) return null;
    const state = ocAuth?.state || 'checking';
    const v2 = (ocAuth?.major ?? 0) >= 2;
    // v2.x ignores the mode for login (one login, `auth login opencode`); 'console' is the allowlisted default (v3.41)
    const v2Login = () => on.ocLogin?.('console');
    // which logout main runs (ocLoginArgs, v3.41): the OpenCode entry when it is logged in, else `auth logout` (asks which)
    const consoleIn = (ocAuth?.providers || []).some((x) => x.id === 'opencode');
    const logoutTitle = t(!consoleIn ? 'sidebar.ocLogoutAuth' : v2 ? 'sidebar.ocLogoutV2' : 'sidebar.ocLogoutTitle');
    const text = (s, title = '') => h('span', { class: 'sb-auth-text' + (state === 'in' ? ' sb-email' : ''), title }, s);
    let auth;
    if (state === 'missing') {
      auth = h('div', { class: 'sb-auth sb-agy-missing' }, text(t('sidebar.ocMissing'), t('sidebar.ocMissingTitle')),
        rowBtn('', t('sidebar.checkAgain'), t('sidebar.checkAgainTitle'), () => on.ocRefresh?.()),
        h('code', { class: 'sb-agy-install', title: t('sidebar.ocInstallTitle') }, OC_INSTALL));
    } else if (state === 'in') {
      const names = (ocAuth.providers || []).map((x) => x.id).join(', ');
      auth = h('div', { class: 'sb-auth' }, text(names || t('sidebar.loggedIn'), t('sidebar.ocInTitle', { providers: names })),
        rowBtn('', t('sidebar.login'), t(v2 ? 'sidebar.ocLoginV2' : 'sidebar.ocAddTitle'), v2 ? v2Login : toggle),
        rowBtn('', t('sidebar.logout'), logoutTitle, () => on.ocLogout?.()));
    } else if (state === 'out') {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.ocFree'), t('sidebar.ocFreeTitle')),
        rowBtn('primary', t('sidebar.login'), t(v2 ? 'sidebar.ocLoginV2' : 'sidebar.ocLoginTitle'), v2 ? v2Login : toggle));
    } else {
      auth = h('div', { class: 'sb-auth' }, text(t('sidebar.checking')));
    }
    return h('li', { class: `sb-acc sb-agy sb-oc auth-${state}`, 'data-id': 'oc' },
      h('div', { class: 'sb-acc-top', title: t('sidebar.ocTitle') },
        h('span', { class: 'sb-adot', title: hasText(`sidebar.authDot.${state}`) ? t(`sidebar.authDot.${state}`) : '' }),
        h('span', { class: 'sb-name' }, 'OpenCode'),
        h('span', { class: 'sb-tag' }, 'oc'),
        h('button', { class: 'sb-x', title: t('sidebar.refreshAuth'), disabled: state === 'checking', onclick: () => on.ocRefresh?.() }, '↻'),
        hideBtn(ocUsed(), () => on.hideOc?.()),
      ),
      auth);
  }

  /** The OpenCode login chooser (like the Add account type menu): normal login (`opencode console login`, the device
   *  code) or one provider (OAuth in the browser, or an API key, `opencode auth login`). v1 only: v2.x has one login. */
  function ocLoginMenuRow() {
    const item = (text, title, fn) => h('button', {
      class: 'sb-add-item sb-oc-item', title,
      onclick: (e) => { e.stopPropagation(); ocLoginMenu = false; fn(); },
    }, text);
    return h('li', { class: 'sb-oc-menu', role: 'menu' },
      item(t('sidebar.ocNormalLogin'), t('sidebar.ocNormalLoginTitle'), () => on.ocLogin?.('console')),
      item(t('sidebar.ocApiKeyLogin'), t('sidebar.ocApiKeyLoginTitle'), () => on.ocLogin?.('auth')));
  }

  /** The Add account type menu (contract v3.30): Claude (the name field, as before), Google Antigravity, Command Code. */
  function addMenuRow() {
    const item = (text, title, fn) => h('button', {
      class: 'sb-add-item', title,
      onclick: (e) => { e.stopPropagation(); addMenu = false; fn(); addFor = null; },
    }, text);
    return h('li', { class: 'sb-add-menu', role: 'menu' },
      item(t('sidebar.addClaude'), t('sidebar.newAccountTitle'), () => { editing = { id: null, ...(addFor ? { forProject: addFor } : {}) }; renderAccounts(); }),
      item(t('sidebar.addAgy'), t('sidebar.addAgyTitle'), () => { renderAccounts(); on.addAgy?.(); }),
      item(t('sidebar.addCmd'), t('sidebar.addCmdTitle'), () => { renderAccounts(); on.addCmd?.(); }),
      item(t('sidebar.addOc'), t('sidebar.addOcTitle'), () => { renderAccounts(); on.addOc?.(); }));
  }

  function renderAccounts() {
    const rows = accounts.map((a) => {
      const isDefault = a.id === 'default';
      if (editing && editing.id === a.id) {
        return h('li', { class: 'sb-acc editing' }, nameInput(labelOf(a), (label) => {
          if (label && label !== a.label) on.renameAccount(a.id, label);
        }));
      }
      const state = a.auth?.state;
      return h('li', { class: 'sb-acc' + (state ? ` auth-${state}` : ''), 'data-id': a.id },
        h('div', { class: 'sb-acc-top', title: isDefault ? `${t('sidebar.systemTitle')}\n${t('sidebar.defaultNote')}` : (a.configDir || '') },
          h('span', { class: 'sb-adot', title: hasText(`sidebar.authDot.${state}`) ? t(`sidebar.authDot.${state}`) : '' }),
          h('span', { class: 'sb-name' }, labelOf(a)),
          isDefault ? h('span', { class: 'sb-tag' }, t('sidebar.system')) : null,
          h('button', {
            class: 'sb-x', title: t('sidebar.refreshAuth'), disabled: state === 'checking',
            onclick: () => on.refreshAuth(a.id),
          }, '↻'),
          isDefault ? null : [
            h('button', { class: 'sb-x', title: t('sidebar.rename'), onclick: () => { editing = { id: a.id }; renderAccounts(); } }, '✎'),
            h('button', { class: 'sb-x', title: t('sidebar.removeAccount'), onclick: () => on.removeAccount(a) }, '×'),
          ],
        ),
        authRow(a, isDefault),
        usageRows(a),
        isDefault ? null : shareRow(a),
      );
    });
    if (editing && editing.id === null) {
      const forProject = editing.forProject;
      rows.push(h('li', { class: 'sb-acc editing' }, nameInput('', (label) => {
        if (label) on.addAccount(label, forProject);
      })));
    }
    const agy = agyRow();
    const cmd = cmdRow();
    const oc = ocRow();
    const ocMenu = oc && (ocAuth?.major ?? 0) < 2 && ocLoginMenu ? ocLoginMenuRow() : null;
    acctList.replaceChildren(...rows, ...(agy ? [agy] : []), ...(cmd ? [cmd] : []), ...(oc ? [oc] : []),
      ...(ocMenu ? [ocMenu] : []),
      h('li', {}, h('button', {
        class: 'sb-add', title: t('sidebar.addAccountTitle'), 'aria-haspopup': 'menu', 'aria-expanded': String(addMenu),
        onclick: (e) => { e.stopPropagation(); addMenu = !addMenu; addFor = null; renderAccounts(); acctList.querySelector('.sb-add-menu')?.scrollIntoView?.({ block: 'nearest' }); },
      }, t('sidebar.addAccount'))),
      ...(addMenu ? [addMenuRow()] : []));
  }
  // the type menu and the OpenCode login chooser close on a click elsewhere or Escape
  document.addEventListener('click', (e) => {
    if (addMenu && !(e.target instanceof Node && acctList.querySelector('.sb-add-menu')?.contains(e.target))) { addMenu = false; addFor = null; renderAccounts(); }
    if (ocLoginMenu && !(e.target instanceof Node && acctList.querySelector('.sb-oc-menu')?.contains(e.target))) { ocLoginMenu = false; renderAccounts(); }
  });
  document.addEventListener('keydown', (e) => {
    if (addMenu && e.key === 'Escape') { addMenu = false; addFor = null; renderAccounts(); }
    if (ocLoginMenu && e.key === 'Escape') { ocLoginMenu = false; renderAccounts(); }
  });

  // reset times and "x dk önce" go stale on their own: redraw once a minute
  setInterval(() => { if (!editing && accounts.some((a) => a.usage)) renderAccounts(); }, 60000);

  // language changed: everything is redrawn; if an account name is being edited, accounts are drawn when editing ends
  // (so the typed name is not lost; nameInput calls renderAccounts when done)
  onLang(() => {
    renderChrome();
    renderProjects();
    renderTeam();
    if (!editing) renderAccounts();
  });

  return {
    /** v3.200 opens the inline name box on a project row (the native right-click menu's Rename). */
    startRename(/** @type {string} */ id) {
      if (!projects.some((/** @type {any} */ x) => x.id === id)) return;
      renamingId = id; renameDraft = {};
      renderProjects();
    },
    /** The general settings popup (v3.42); its ⚙ button sits in the title bar (app.js). */
    openSettings,
    /** v3.120 Studio's ⌘K palette: a project's settings popup (the row's ⚙), by id; false when there is no such project. */
    openProjectSettings(/** @type {string} */ id) {
      const p = projects.find((/** @type {any} */ x) => x.id === id);
      if (p) openProjectSettings(p);
      return Boolean(p);
    },
    /**
     * v3.122 Studio's Settings page: a setting's label and live control (the Office popup's own elements, never shown
     * twice: Studio reads them and drives them with their own change events). Voice keys come from voice.js.
     */
    settingControl(/** @type {string} */ key) {
      if (key.startsWith('voice')) {
        const v = voiceControls();
        const cv = v && conversationControls();
        const pair = v && { voiceEnabled: [v.enabledLabel, v.enabled], voiceLang: [v.langLabel, v.lang], voiceModel: [v.modelLabel, v.model], voiceSend: [v.sendLabel, v.send], voiceKey: [v.keyLabel, v.key], voiceConv: cv && [cv.enabledLabel, cv.enabled], voiceConvVoice: cv && [cv.voiceLabel, cv.voice], voiceConvRate: cv && [cv.rateLabel, cv.rate], voiceConvAuto: cv && [cv.autoLabel, cv.auto] }[key];
        return pair ? { label: pair[0], control: pair[1], state: key === 'voiceModel' ? v.modelState : null, download: key === 'voiceModel' ? v.download : null } : null;
      }
      const pair = officeControls[key];
      return pair ? { label: pair[0], control: pair[1], reset: key === 'bot' ? botReset : null } : null;
    },
    /** v3.122 Studio's Team section: team mode, members, role presets, desk states and projects (read-only). */
    teamData: () => ({ teamMode: team.teamMode, staff: team.staff, presets: team.presets, desks, projects, lang: locale() }),
    /** v3.124 Studio's Team page "Custom role" card: the Office's role wizard (a saved role goes on to the member editor). */
    openRoleWizard: (/** @type {any} */ opts) => openWizard(opts || {}),
    /** v3.124 Studio's Team page → Edit: the Office's own member popup (its fields, save and checks), drawn as a side sheet. */
    editMember: (m, initialPreset = '') => editMember(m, initialPreset, 'st-sheet-modal'),
    /** v3.122 the Skills packs (fresh rows, the same calls as the popup's). */
    skillsSection: () => skillsSection(),
    /** Studio's Settings → Mail accounts: live list, sessions switch, add, edit, test, remove (null when mail is off). */
    mailSection: () => mail?.section() || null,
    /** Studio's Settings → iCloud backup: the same section the popup shows (null when the bridge has no icloud API). */
    icloudSection: () => (window.agentOffice?.icloud ? icloudSection({ h, t, api: window.agentOffice.icloud, modal: { open: openModal, close: closeModal } }) : null),
    /** v3.122 the accounts (id, label, sign-in state) and the Office's own sign-in call. */
    accountList: () => accounts.map((/** @type {any} */ a) => ({ id: a.id, label: labelOf(a), state: a.auth?.state || '', engine: a.engine || 'claude' })),
    login: (/** @type {string} */ id) => on.login(id),
    /** v3.122 the projects (id, name) for Studio's per-project settings. */
    projectList: () => projects.filter((/** @type {any} */ p) => !p.staffOwner).map((/** @type {any} */ p) => ({ id: p.id, name: p.name })),
    /**
     * v3.122 a project's main settings inline (account, Auto-approve, skip permissions, context cap): the project popup's
     * own controls and draft; save() applies what changed, the account first, like the popup's Save.
     */
    projectInline(/** @type {string} */ id) {
      const p = projects.find((/** @type {any} */ x) => x.id === id);
      if (!p) return null;
      const map = new Map();
      badFields.clear();
      // v3.148 grouped for Studio's form: each control is one row (label left, control right) under a small group title
      const group = (/** @type {string} */ title, /** @type {Node[]} */ ...rows) => h('div', { class: 'st-pgroup' }, h('div', { class: 'st-pgroup-title' }, title), ...rows);
      const body = h('div', { class: 'st-set-project' },
        group(t('studio.set.pgAccount'), accountSelect(p), economySelect(p), contextCapSelect(p), savingsSelect(p), h('div', { class: 'st-pnote' }, t('sidebar.savingsNextStart')), backupSelect(p), limitModelSelect(p), delegatesControl(p)),
        group(t('studio.set.pgFolder'), folderControl(p)),
        group(t('studio.set.pgBudget'), budgetControl(p)),
        group(t('studio.set.pgPermissions'), autoApproveToggle(p), skipPermissionsToggle(p), autoDevelopToggle(p)),
        group(t('studio.set.pgMcp'), shareMcpToggle(p)),
        group(t('sidebar.subagentPacks'), projectSubagentSection(p)));
      // the controls queue into `draft`: point it at this map before their own change handlers run (capture phase)
      for (const type of ['change', 'input']) body.addEventListener(type, () => { draft = map; }, true);
      return {
        body,
        dirty: () => map.size > 0,
        bindSave: (/** @type {HTMLButtonElement} */ btn) => { saveButton = btn; syncSave(); },
        save: async () => {
          const pending = new Map(map);
          map.clear();
          await applyDraft(pending);
        },
      };
    },
    /** v3.120 the Settings popup's Skills section on its own (the same rows and calls). */
    openSkills() {
      openModal(t('sidebar.skills'), [skillsSection()], [h('button', { class: 'sb-btn primary', onclick: () => closeModal() }, t('sidebar.close'))], 'sb-modal-global');
    },
    /** v3.120 the Settings popup's voice rows on their own; false when voice is not available. */
    openVoice() {
      const rows = voiceSettingsRows();
      if (!rows.length) return false;
      openModal(t('studio.cmd.voice'), rows, [h('button', { class: 'sb-btn primary', onclick: () => closeModal() }, t('sidebar.close'))], 'sb-modal-global');
      return true;
    },
    /** Language setting, active language and languages: { setting: 'auto' | code, lang, languages: [{ code, name }] }. */
    setLanguage(li) {
      if (!li) return;
      if (Array.isArray(li.languages)) languages = li.languages;
      langSetting = languages.some((l) => l.code === li.setting) ? li.setting : 'auto';
      renderLanguages();
    },
    /** Theme picker: options after Auto (src/themes.mjs themeChoices) and the setting ('auto' | name). */
    /** Appearance pickers (v3.74): look 'pixel' | 'claude', mode 'system' | 'light' | 'dark'. */
    setAppearance(look, mode) {
      lookSetting = look;
      modeSetting = mode;
      renderAppearance();
      renderMcpHead();
    },
    setThemes(choices, setting) {
      if (Array.isArray(choices)) themeChoices = choices;
      if (typeof setting === 'string') themeSetting = setting;
      renderThemes();
    },
    /** Setting to resume the last session on launch. */
    setResume(on) { resumeBox.checked = on !== false; syncResumeWork(); },
    /** Setting to carry on interrupted work at launch (greyed while "continue last session" is off). */
    setResumeWork(on) { resumeWorkBox.checked = on !== false; syncResumeWork(); },
    /** The button is working (main checks the transcripts): no second click meanwhile. */
    setResuming(on) { resumeAllBtn.disabled = Boolean(on); },
    /**
     * Result of "Resume unfinished work": { resumed: [{ id, name }], skipped: [{ id, name }] } (main's
     * resumeUnfinished), shown under the button for a while; null hides it.
     */
    showResumed(r) {
      clearTimeout(noteTimer);
      if (!r) { resumeNote.hidden = true; return; }
      const names = (list) => list.map((x) => x.name).join(', ');
      const resumed = Array.isArray(r.resumed) ? r.resumed : [];
      const skipped = Array.isArray(r.skipped) ? r.skipped : [];
      const lines = [resumed.length ? t('sidebar.resumeUnfinishedDone', { n: resumed.length, names: names(resumed) }) : t('sidebar.resumeUnfinishedNone')];
      if (skipped.length) lines.push(t('sidebar.resumeUnfinishedSkipped', { names: names(skipped) }));
      resumeNote.textContent = lines.join('\n');
      resumeNote.classList.toggle('is-none', !resumed.length);
      resumeNote.hidden = false;
      noteTimer = setTimeout(() => { resumeNote.hidden = true; }, 12000);
    },
    /** Manager mode setting (the boss delegates to agents). */
    setManager(on) { managerBox.checked = on !== false; },
    setChrome(on) { chromeBox.checked = on !== false; },
    /** v3.83 team mode, the staff and the preset roles (main's staff:list). */
    setDesks(list) {
      const next = Array.isArray(list) ? list : [];
      if (JSON.stringify(next) === JSON.stringify(desks)) return;
      desks = next;
      renderTeam();
    },
    setTeam(v) {
      team = { teamMode: v?.teamMode === true, staff: Array.isArray(v?.staff) ? v.staff : [], presets: Array.isArray(v?.presets) ? v.presets : [] };
      renderTeam();
    },
    /** "Share MCP servers between projects" setting (v3.9). */
    /** MCP guard: the thrash / failed-server state of a project's running chat (null clears it). */
    setMcpGuard(/** @type {string} */ id, /** @type {any} */ g) { if (g) mcpGuards.set(id, g); else mcpGuards.delete(id); renderProjects(); },
    setShareMcp(on) { shareMcpBox.checked = on !== false; },
    setFullAccessDefault(on) { fullAccessDefaultBox.checked = on === true; },
    /** "Reload sessions when MCP changes" setting (v3.11). */
    setReloadMcp(on) { reloadMcpBox.checked = on !== false; },
    /** "Chat view" setting (v3.80; off unless set). */
    setChatView(on) { chatViewBox.checked = on === true; },
    setExperience(v) { experienceValue = v === 'studio' ? 'studio' : 'office'; experienceSelect.value = experienceValue; },
    /** v3.85 mail accounts ({ accounts, encryption }) and the outbox ({ drafts, pending }). */
    setMailAccounts(v) { mail?.setAccounts(v); },
    setMailOutbox(v) { mail?.setOutbox(v); },
    /** "3D office" setting (v3.81; off unless set). */
    setOffice3d(on) { office3dBox.checked = on === true; },
    /** "Backup account at the usage limit" setting (v3.17). */
    setFallback(on) { fallbackBox.checked = on !== false; },
    /** Minutes after which an idle background session sleeps (0 = off). */
    setSleep(minutes) {
      if (!SLEEP_CHOICES.includes(minutes)) return;
      sleepMinutes = minutes;
      renderSleep();
    },
    /** v3.133 the global economy switch. */
    setEconomy(value) { economyGlobal = value === true; economyBox.checked = economyGlobal; },
    /** "Keep computer awake" setting (v3.78): 'off' | 'working' | 'always'. */
    setKeepAwake(value) {
      if (!KEEP_AWAKE_CHOICES.includes(value)) return;
      keepAwake = value;
      renderKeepAwake();
    },
    /** Bot color shown in the picker. */
    setBotColor(hex) { botInput.value = hex || '#3fb6a8'; },
    /** Project list, active project, working state and accounts. */
    setState(s) {
      projects = s.projects || [];
      accounts = s.accounts || [];
      claudeModels = s.claudeModels || {};
      activeId = s.activeId;
      status = new Map((s.status || []).map((x) => [x.id, x.isRunning]));
      asleep = new Set((s.status || []).filter((x) => x.isAsleep).map((x) => x.id));
      dirGone = new Set((s.status || []).filter((x) => x.dirMissing).map((x) => x.id));
      unpushed = new Map((s.status || []).filter((x) => x.unpushed > 0).map((x) => [x.id, x.unpushed]));
      attn = new Map((s.status || []).filter((x) => x.attention).map((x) => [x.id, x.attention]));
      const pk = JSON.stringify([projects, activeId, [...status], [...asleep], [...dirGone], [...unpushed], [...attn], accounts.map((a) => [a.id, a.label, a.auth?.state]), claudeModels]);
      if (pk !== projKey) { projKey = pk; renderProjects(); renderTeam(); }
      const ak = JSON.stringify([accounts, agyShown(), cmdShown(), ocShown()]);
      if (ak !== acctKey && !editing) { acctKey = ak; renderAccounts(); }
    },
    /** Antigravity's login state (contract v3.24, main's AgyAuth). */
    setAgyAuth(a) {
      const before = JSON.stringify([agyAuth?.state, agyAuth?.email]);
      agyAuth = a || null;
      if (before !== JSON.stringify([agyAuth?.state, agyAuth?.email])) renderProjects();
      if (!editing) renderAccounts();
    },
    /** Command Code's login state (contract v3.30, main's CmdAuth). */
    setCmdAuth(a) {
      const before = cmdAuth?.state;
      cmdAuth = a || null;
      if (before !== cmdAuth?.state) renderProjects();
      if (!editing) renderAccounts();
    },
    /** OpenCode's login state (contract v3.40, main's OcAuth). */
    setOcAuth(a) {
      ocAuth = a || null;
      if (!editing) renderAccounts();
    },
    /** The Antigravity / Command Code / OpenCode rows' setting (contract v3.30, prefs showAgyAccount / showCmdAccount). */
    setEngineRows(p) {
      showAgy = typeof p?.showAgyAccount === 'boolean' ? p.showAgyAccount : null;
      showCmd = typeof p?.showCmdAccount === 'boolean' ? p.showCmdAccount : null;
      showOc = typeof p?.showOcAccount === 'boolean' ? p.showOcAccount : null;
      if (!editing) renderAccounts();
    },
    /** Today's token usage per project: [{ id, usd, total, pct }] (contract v3.13); the line opens the usage panel. */
    setTokenBriefs(list) {
      briefs = new Map((Array.isArray(list) ? list : []).filter((b) => b && b.id).map((b) => [b.id, b]));
      for (const li of el.querySelectorAll('.sb-proj[data-id]')) {   // local rows only, not remote ones (data-key)
        const btn = li.querySelector('.sb-cost');
        if (!btn) continue;
        const b = briefs.get(li.dataset.id);
        const p = projects.find((x) => x.id === li.dataset.id);
        btn.hidden = !b || !p || !cap(engineOfRow(p), 'cost').ok; // Antigravity: no token counts (contract v3.36)
        btn.textContent = costText(b);
        btn.title = costTip(b);
        const bar = li.querySelector('.sb-budget');
        if (bar) fillBudgetBar(bar, li.dataset.id);
      }
    },
    /** OfficeData.projects: working / delivered / boss by project name. */
    setStats(list) {
      stats = new Map((list || []).map((s) => [s.name, s]));
      for (const li of el.querySelectorAll('.sb-proj[data-id]')) {   // local rows only, not remote ones (data-key)
        const p = projects.find((x) => x.id === li.dataset.id);
        const s = p && stats.get(p.name);
        const t = statsText(s);
        const st = li.querySelector('.sb-stats');
        if (st.textContent !== t) { st.textContent = t; st.title = t; }
        li.querySelector('.sb-boss').hidden = !isBossHere(s);
      }
    },
  };
}
