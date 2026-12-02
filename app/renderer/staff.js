// Team: staff (contract v3.83): the TEAM panel's rows and the member popup, drawn into the sidebar (sidebar.js passes
// its own h / openModal / closeModal). The team lives in Agent Office: nothing here touches a project folder. Main
// keeps and checks the list (staff:list / staff:save / staff:remove, src/staff.js).
import { roleOf, byDepartment, deptLabel, groupRoles, DEPARTMENTS, staffModelChoices } from '../src/staff-view.mjs';
import { bossModelChoices } from '../src/engine-caps.mjs';
import { sidebarTeam } from '../src/team-view.mjs';
import { avatarPicker, fillAvatar } from './avatar-view.js';
import { initials } from '../src/studio-team.mjs';

const hueOf = (s) => { let x = 7; for (const c of String(s)) x = (Math.imul(x, 31) + c.charCodeAt(0)) >>> 0; return x % 360; };

/**
 * The TEAM list: department headers (none when no member has one), a card per member. With c.scopeProject (a project
 * id or '') the list shows only that project's members (none without a project), their cards leave out the project
 * names (the project is implied) and an "All (N)" link (c.onAll) opens the Team page with everyone.
 * @param {{ h: Function, t: Function, lang: string, staff: any[], presets: any[], projects: any[], accounts: any[], labelOf: Function, onEdit: (m: any) => void,
 *   scopeProject?: string, onAll?: () => void, desks?: any[], onDesk?: (projectId: string, staffId: string) => void, onPersonal?: (staffId: string) => void }} c  desks: main's desk states (v3.83)
 * @returns {HTMLElement[]}
 */
export function teamRows(c) {
  const { h, t } = c;
  if (!c.staff.length) return [h('li', { class: 'sb-staff-empty' }, t('staff.empty'))];
  const scoped = typeof c.scopeProject === 'string';
  const { members, total } = scoped ? sidebarTeam(c.staff, c.projects, c.scopeProject) : { members: c.staff, total: c.staff.length };
  const all = scoped ? [h('li', { class: 'sb-staff-all' }, h('button', { class: 'sb-add', onclick: () => c.onAll?.() }, t('staff.showAll', { n: total })))] : [];
  const groups = byDepartment(members);
  const named = groups.some((g) => g.head);
  if (scoped && !members.length) return [...(c.scopeProject ? [h('li', { class: 'sb-staff-empty' }, t('studio.teamPage.noneHere'))] : []), ...all];
  return [...groups.flatMap((g) => [
    ...(named ? [h('li', { class: 'sb-role-head' }, g.head || t('staff.noDepartment'))] : []),
    ...g.members.map((m) => card(c, m)),
  ]), ...all];
}

/** v3.90: the desk most recently opened from a card, per member (renderer memory only). */
const lastDesk = new Map();
/** Member ids whose "+N" desk chips are expanded; survives re-renders (like board-view's expanded set). */
const expandedDesks = new Set();

/**
 * v3.90 "Talk": which desk a click opens. The most recently used open desk of the member, else any open desk, else the
 * only assigned project, else the personal workspace (projectId '').
 * @returns {string} a project id, or '' for the personal workspace
 */
export function talkTarget(m, desks, allowedIds, ownId) {
  const mine = (desks || []).filter((d) => d.staffId === m.id && d.state !== 'off');
  const last = lastDesk.get(m.id);
  const pick = mine.find((d) => d.projectId === last) || mine.find((d) => d.state === 'busy') || mine[0];
  if (pick) return pick.projectId === ownId ? '' : pick.projectId;
  return allowedIds.length === 1 ? allowedIds[0] : '';
}

/** Project chips shown on a member card before the rest fold into a "+N" toggle. */
const DESK_CHIPS_SHOWN = 3;

function card(c, m) {
  const { h, t } = c;
  const role = roleOf(m, c.presets, c.lang);
  const projects = m.projects === 'all' ? t('staff.allProjects')
    : m.projects.map((id) => c.projects.find((p) => p.id === id)?.name).filter(Boolean).join(', ') || t('staff.noProjects');
  const acc = m.accountId ? c.accounts.find((a) => a.id === m.accountId) : null;
  // v3.83 desks: one chip per project the member may work on (● at work, ○ open, ◌ asleep, + no desk yet); a click opens it
  // v3.83 amendment: members' personal workspaces are no project chips (each member's own is the "personal" chip)
  const scoped = typeof c.scopeProject === 'string';
  const allowed = (m.projects === 'all' ? c.projects.filter((p) => !p.hq) : c.projects.filter((p) => m.projects.includes(p.id))).filter((p) => !p.staffOwner)
    .filter((p) => !scoped || p.id === c.scopeProject);
  const own = c.projects.find((p) => p.staffOwner === m.id);
  const deskOf = (pid) => (c.desks || []).find((d) => d.staffId === m.id && d.projectId === pid);
  const mark = { busy: '●', idle: '○', asleep: '◌', off: '○' };
  // Desks that are at work or open come first so the collapsed row keeps the useful chips; the rest fold into "+N".
  const rank = (p) => { const d = deskOf(p.id); return d?.state === 'busy' ? 0 : d && d.state !== 'off' ? 1 : 2; };
  // While a card is expanded the chips keep their natural order, so they do not jump on desk state changes.
  const ordered = expandedDesks.has(m.id) ? allowed : allowed.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
  const chips = ordered.map((p, i) => {
    const d = deskOf(p.id);
    return h('button', {
      class: `sb-desk sb-desk-proj ${d ? d.state : 'none'}${i >= DESK_CHIPS_SHOWN ? ' sb-desk-extra' : ''}`, title: `${p.name} - ${t(`staff.desk.${d ? d.state : 'none'}`, { project: p.name })}`,
      onclick: (e) => { e.stopPropagation(); lastDesk.set(m.id, p.id); c.onDesk?.(p.id, m.id); },
    }, `${d ? mark[d.state] : '+'} ${scoped ? t('staff.deskHere') : p.name}`);
  });
  if (c.onPersonal) {
    const d = own ? deskOf(own.id) : null;
    chips.unshift(h('button', {
      class: `sb-desk sb-desk-own ${d ? d.state : 'none'}`, title: t('staff.personalTitle'),
      onclick: (e) => { e.stopPropagation(); if (own) lastDesk.set(m.id, own.id); c.onPersonal?.(m.id); },
    }, `${d ? mark[d.state] : '+'} ${t('staff.personal')}`));
  }
  if (c.onPersonal && c.onDesk) {
    chips.unshift(h('button', {
      class: 'sb-desk sb-desk-talk', title: t('staff.talkTitle', { name: m.name }),
      onclick: (e) => {
        e.stopPropagation();
        const pid = talkTarget(m, c.desks, allowed.map((p) => p.id), own?.id);
        if (pid) { lastDesk.set(m.id, pid); c.onDesk(pid, m.id); } else { if (own) lastDesk.set(m.id, own.id); c.onPersonal(m.id); }
      },
    }, t('staff.talk')));
  }
  if (ordered.length > DESK_CHIPS_SHOWN) {
    const isOpen = expandedDesks.has(m.id);
    const more = h('button', {
      class: 'sb-desk sb-desk-more', title: t('staff.moreDesks'),
      onclick: (e) => {
        e.stopPropagation();
        const box = e.currentTarget.parentElement;
        const open = box.classList.toggle('expanded');
        if (open) expandedDesks.add(m.id); else expandedDesks.delete(m.id);
        e.currentTarget.textContent = open ? '\u2212' : `+${ordered.length - DESK_CHIPS_SHOWN}`;
      },
    }, isOpen ? '\u2212' : `+${ordered.length - DESK_CHIPS_SHOWN}`);
    chips.push(more);
  }
  const atWork = (c.desks || []).filter((d) => d.staffId === m.id && d.state === 'busy' && (!scoped || d.projectId === c.scopeProject))
    .map((d) => c.projects.find((p) => p.id === d.projectId)?.name).filter(Boolean);
  return h('li', {
    class: 'sb-proj sb-staff sb-member-card', 'data-staff': m.id, style: `--staff-h: ${hueOf(m.name)}`,
    title: [role.description, role.writesCode ? '' : t('staff.noCode')].filter(Boolean).join('\n'),
    onclick: () => c.onEdit(m),
  },
  (() => { const a = h('span', { class: 'sb-dot sb-avatar' }, h('span', { class: 'sb-eyes' })); if (m.avatar) fillAvatar(a, m.avatar, null, 22); return a; })(),
  h('span', { class: 'sb-name' }, m.name),
  h('span', { class: 'sb-icons' }, h('button', { class: 'sb-x sb-gear', title: t('staff.edit'), onclick: (e) => { e.stopPropagation(); c.onEdit(m); } }, '⚙')),
  h('div', { class: `sb-staff-state${atWork.length ? ' working' : ''}` }, atWork.length && !scoped ? t('staff.working', { role: role.name, projects: atWork.join(', ') }) : role.name),
  chips.length ? h('div', { class: `sb-desks${expandedDesks.has(m.id) && ordered.length > DESK_CHIPS_SHOWN ? ' expanded' : ''}` }, ...chips) : scoped ? null : h('div', { class: 'sb-staff-where', title: projects }, t('staff.where', { projects })),
  acc ? h('div', { class: 'sb-staff-where' }, c.labelOf(acc)) : null);
}

/**
 * The member popup: add (member null) or edit. Saving goes through main (names unique, projects and accounts checked).
 * The role's settings are always on show and editable: a preset fills them in (name, description, instructions,
 * writes code, its suggested skill packs) and the member keeps only what differs from the preset, so a preset's later
 * wording still reaches it; "own role" keeps what is in the fields. listPacks() → the skill packs ([{ id, name }]).
 * v3.84: the picker groups roles by department (the person's own roles marked ★) and ends with "Own role…" and the
 * role wizard; a preset fills the department when it is empty or one of the functions; the member's own MCP tools
 * (listTools() → app-added servers) reach all its desks; a role from the person's library can be removed here.
 * @param {{ h: Function, t: Function, lang: string, member: any, staff: any[], presets: any[], projects: any[], accounts: any[], labelOf: Function,
 *   openModal: Function, closeModal: Function, save: (form: any) => Promise<any>, remove: (id: string) => Promise<any>, listPacks?: () => Promise<any[]>,
 *   listTools?: () => Promise<any[]>, openWizard?: () => void, removeRole?: (id: string) => Promise<any>, initialPreset?: string,
 *   mailAccounts?: { id: string, label: string, address: string }[],
 *   defaultProject?: string, personal?: any, hasBadFields?: Function, reload?: Function, bindSave?: Function }} c
 */
export function openMemberEditor(c) {
  const { h, t } = c;
  const m = c.member;
  const l = c.lang === 'tr' ? 'tr' : 'en';
  const own = Boolean(m && !m.role?.preset);
  const field = (label, input, hint) => h('label', { class: 'sb-field' }, h('span', { class: 'sb-field-label' }, label), input, hint ? h('span', { class: 'sb-field-hint' }, hint) : null);
  const name = h('input', { class: 'sb-input', value: m?.name || '', maxLength: 40, placeholder: t('staff.namePh') });
  const WIZARD = '__wizard';
  const role = h('select', { class: 'sb-acct sb-role-pick' },
    ...groupRoles(c.presets).map((g) => h('optgroup', { label: g.dept ? deptLabel(t, g.dept) : t('staff.noDepartment') },
      ...g.roles.map((d) => h('option', { value: d.id, selected: m?.role?.preset === d.id }, `${d.custom ? '★ ' : ''}${d.name[l]}`)))),
    h('option', { value: '', selected: own }, t('staff.ownRole')),
    c.openWizard ? h('option', { value: WIZARD }, t('staff.wizard.pick')) : null);
  if (!m) role.value = c.presets.some((d) => d.id === c.initialPreset) ? c.initialPreset : c.presets[0]?.id || '';
  let lastRole = role.value;
  const presetOf = () => c.presets.find((d) => d.id === role.value) || null;
  // the department: free text with the functions and the team's own labels suggested; a preset fills it when it is
  // empty or still one of the functions' names
  const departments = [...new Set([...DEPARTMENTS.map((d) => deptLabel(t, d)), ...c.staff.map((x) => x.department).filter(Boolean)])];
  const dept = h('input', { class: 'sb-input', value: m?.department || '', maxLength: 30, placeholder: t('staff.departmentPh'), list: 'sb-departments' });
  const deptList = h('datalist', { id: 'sb-departments' }, ...departments.map((d) => h('option', { value: d })));
  const fillDept = (def) => {
    const cur = dept.value.trim();
    if (def?.department && (!cur || DEPARTMENTS.some((d) => deptLabel(t, d) === cur))) dept.value = deptLabel(t, def.department);
  };
  const roleName = h('input', { class: 'sb-input', maxLength: 40, placeholder: t('staff.roleNamePh') });
  const roleDesc = h('textarea', { rows: 3, maxLength: 400, placeholder: t('staff.descriptionPh') });
  const brief = h('textarea', { rows: 10, maxLength: 4000, placeholder: t('staff.briefPh'), class: 'sb-brief' });
  const noCode = h('input', { type: 'checkbox' });
  /** pack id → 'inherit' | 'on' | 'off'; the selects are drawn when the list arrives */
  const packPick = new Map();
  const packBox = h('div', { class: 'sb-staff-packs' });
  const drawPacks = (packs) => packBox.replaceChildren(...packs.map((pk) => {
    const suggested = (presetOf()?.skillPacks || []).includes(pk.id);
    const sel = h('select', { class: 'sb-acct sb-mode', onchange: (e) => packPick.set(pk.id, e.target.value) },
      ...[['inherit', t('staff.packProject')], ['on', t('sidebar.skillPackOn')], ['off', t('sidebar.skillPackOff')]]
        .map(([v, label]) => h('option', { value: v, selected: (packPick.get(pk.id) || 'inherit') === v }, label)));
    return h('div', { class: 'sb-botcolor sb-langrow' }, h('span', {}, suggested ? `${pk.name} (${t('staff.packSuggested')})` : pk.name), sel);
  }));
  let packList = [];
  /** The fields from a preset (its suggested packs on, the rest the project's). */
  const fill = (def) => {
    fillDept(def);
    if (!m) tickTools(def);
    roleName.value = def.name[l];
    roleDesc.value = def.description[l];
    brief.value = def.brief;
    noCode.checked = !def.writesCode;
    packPick.clear();
    for (const id of def.skillPacks || []) packPick.set(id, 'on');
    drawPacks(packList);
  };
  // v3.84 the member's own MCP tools: app-added servers, ticked by id; a new member gets the role's suggested ones
  /** @type {any[]} */
  let toolList = [];
  const toolPick = new Set(Array.isArray(m?.tools) ? m.tools : []);
  const toolBox = h('div', { class: 'sb-scope-list sb-staff-tools' });
  const leanMcp = h('input', { type: 'checkbox', checked: m ? m.leanMcp === true : true });   // a new member starts lean; an existing one keeps its setting
  const toolNote = h('div', { class: 'sb-field-hint' });
  const drawTools = () => {
    const wanted = presetOf()?.tools || [];
    toolBox.replaceChildren(...toolList.map((s) => h('label', {},
      h('input', { type: 'checkbox', checked: toolPick.has(s.id), onchange: (e) => (e.target.checked ? toolPick.add(s.id) : toolPick.delete(s.id)) }),
      ' ', s.name, s.host ? h('span', { class: 'sb-dim' }, ` · ${s.host}`) : null)));
    const missing = wanted.filter((n) => !toolList.some((s) => s.name === n));
    toolNote.textContent = missing.length ? t('staff.toolsMissing', { tools: missing.join(', ') }) : toolList.length ? '' : t('staff.toolsNone');
    toolNote.hidden = !toolNote.textContent;
  };
  function tickTools(def) {
    toolPick.clear();
    for (const s of toolList) if ((def?.tools || []).includes(s.name)) toolPick.add(s.id);
    drawTools();
  }
  const reset = h('button', { class: 'sb-btn sb-reset-role', title: t('staff.resetRoleTitle'), onclick: (e) => { e.preventDefault(); const d = presetOf(); if (d) fill(d); } }, t('staff.resetRole'));
  const def0 = presetOf();
  if (def0) fill(def0);
  if (m) {
    if (m.role?.name) roleName.value = m.role.name;
    if (m.role?.description) roleDesc.value = m.role.description;
    if (m.role?.brief) brief.value = m.role.brief;
    if (typeof m.role?.writesCode === 'boolean') noCode.checked = !m.role.writesCode;
    packPick.clear();
    for (const [id, on] of Object.entries(m.skillPacks || {})) packPick.set(id, on ? 'on' : 'off');
  }
  const dropRole = h('button', {
    class: 'sb-btn sb-warn sb-reset-role', onclick: async (e) => {
      e.preventDefault();
      const d = presetOf();
      if (!d?.custom || !c.removeRole || !confirm(t('staff.roleRemoveConfirm', { name: d.name[l] }))) return;
      const r = await c.removeRole(d.id);
      if (r?.ok) c.closeModal();
    },
  }, t('staff.roleRemove'));
  const showRole = () => { reset.hidden = !presetOf(); dropRole.hidden = !presetOf()?.custom; };
  role.addEventListener('change', () => {
    if (role.value === WIZARD) { role.value = lastRole; c.openWizard?.(); return; }
    lastRole = role.value;
    const d = presetOf();
    if (d) fill(d);
    showRole();
  });
  showRole();
  c.listPacks?.().then((packs) => { packList = Array.isArray(packs) ? packs : []; drawPacks(packList); }).catch(() => {});
  c.listTools?.().then((list) => {
    toolList = Array.isArray(list) ? list : [];
    if (!m) tickTools(presetOf()); else drawTools();
  }).catch(() => {});
  const roleBox = h('div', { class: 'sb-own-role' },
    field(t('staff.roleName'), roleName),
    field(t('staff.description'), roleDesc),
    field(t('staff.brief'), brief, t('staff.briefHint')),
    h('label', { class: 'sb-botcolor sb-langrow' }, h('span', {}, t('staff.noCode')), noCode),
    field(t('staff.skillPacks'), packBox, t('staff.skillPacksHint')),
    field(t('staff.tools'), h('div', {}, toolBox, toolNote), t('staff.toolsHint')),
    h('label', { class: 'sb-botcolor sb-langrow' }, h('span', {}, t('staff.leanMcp')), leanMcp),
    h('div', { class: 'sb-role-actions' }, reset, dropRole));
  /** The role to save: a preset with only what differs from it, or the fields as an own role. */
  const roleForm = () => {
    const d = presetOf();
    const same = (a, b) => String(a || '').replace(/\r\n?/g, '\n').trim() === String(b || '').replace(/\r\n?/g, '\n').trim();
    if (!d) return { name: roleName.value, description: roleDesc.value, brief: brief.value, ...(noCode.checked ? { writesCode: false } : {}) };
    return {
      preset: d.id,
      ...(same(roleName.value, d.name[l]) ? {} : { name: roleName.value }),
      ...(same(roleDesc.value, d.description[l]) ? {} : { description: roleDesc.value }),
      ...(same(brief.value, d.brief) ? {} : { brief: brief.value }),
      ...(!noCode.checked === d.writesCode ? {} : { writesCode: !noCode.checked }),
    };
  };
  const account = h('select', { class: 'sb-acct' }, h('option', { value: '' }, t('staff.projectAccount')),
    ...c.accounts.map((a) => h('option', { value: a.id, selected: m?.accountId === a.id }, c.labelOf(a))));
  const modelSelect = (cur) => h('select', { class: 'sb-acct' }, h('option', { value: '' }, t('staff.modelDefault')),
    ...staffModelChoices(bossModelChoices('claude'), cur).map((o) => h('option', { value: o.value, selected: cur === o.value }, o.label)));
  const model = modelSelect(m?.model || '');
  const fallbackModel = modelSelect(m?.fallbackModel || '');
  const all = h('input', { type: 'checkbox', checked: m?.projects === 'all', onchange: () => { for (const b of boxes) b.disabled = all.checked; } });
  const picked = new Set(Array.isArray(m?.projects) ? m.projects : !m && c.defaultProject ? [c.defaultProject] : []);   // a new member made inside a project starts scoped to it
  const boxes = c.projects.map((p) => h('input', { type: 'checkbox', value: p.id, checked: picked.has(p.id), disabled: m?.projects === 'all' }));
  const scope = h('div', { class: 'sb-scope' },
    h('label', { class: 'sb-scope-all' }, all, ' ', t('staff.allProjects')),
    h('div', { class: 'sb-scope-list' }, ...c.projects.map((p, i) => h('label', {}, boxes[i], ' ', p.name))));
  // v3.85 mail: the accounts this member may read and draft from; the guard is explained right there
  const mailPick = new Set(Array.isArray(m?.mail) ? m.mail : []);
  // v3.88 the personal workspace's session settings: the project popup's own controls (given by the sidebar); a
  // member with mail is told that its desks ask whatever the switches say
  const ps = c.personal || null;
  const personalMail = h('span', { class: 'sb-field-hint', hidden: mailPick.size === 0 }, t('staff.personalMailHint'));
  const mailList = c.mailAccounts || [];
  const mailBox = h('div', { class: 'sb-scope-list sb-staff-mail' }, ...(mailList.length ? mailList.map((a) => h('label', {},
    h('input', { type: 'checkbox', checked: mailPick.has(a.id), onchange: (e) => { if (e.target.checked) mailPick.add(a.id); else mailPick.delete(a.id); personalMail.hidden = mailPick.size === 0; } }),
    ' ', a.label, h('span', { class: 'sb-dim' }, ` · ${a.address}`))) : [h('span', { class: 'sb-field-hint' }, t('staff.mailNone'))]));
  const avatarState = { avatar: m?.avatar || null };
  // phase 2: approval mode, tool limits and per-project Full confirmation (all apply on the desk's next start)
  const approval = h('select', { class: 'sb-select' }, ...['inherit', 'ask', 'edits', 'full'].map((v) => h('option', { value: v, selected: (m?.approval || 'inherit') === v }, t(`staff.approvalOpt.${v}`))));
  const denyPick = new Set(Array.isArray(m?.deny) ? m.deny : []);
  const denyBox = h('div', { class: 'sb-scope-list' }, ...['bash', 'web', 'edit', 'mcp'].map((g) => h('label', {},
    h('input', { type: 'checkbox', checked: denyPick.has(g), onchange: (e) => { if (e.target.checked) denyPick.add(g); else denyPick.delete(g); } }), ' ', t(`staff.denyOpt.${g}`))));
  const fullPick = new Set(Array.isArray(m?.fullOk) ? m.fullOk : []);
  const fullBox = h('div', { class: 'sb-scope-list sb-staff-fullok' });
  const drawFull = () => {
    fullBox.replaceChildren();
    fullBox.hidden = approval.value !== 'full';
    if (fullBox.hidden) return;
    const ids = all.checked ? c.projects.map((p) => p.id) : boxes.filter((b) => b.checked).map((b) => b.value);
    fullBox.append(h('span', { class: 'sb-field-hint' }, t('staff.fullHint')));
    for (const p of c.projects.filter((x) => ids.includes(x.id))) {
      fullBox.append(h('label', {}, h('input', { type: 'checkbox', checked: fullPick.has(p.id), onchange: (e) => { if (e.target.checked) fullPick.add(p.id); else fullPick.delete(p.id); } }), ' ', t('staff.fullConfirm', { name: p.name })));
    }
  };
  approval.addEventListener('change', drawFull);
  all.addEventListener('change', drawFull);
  for (const b of boxes) b.addEventListener('change', drawFull);
  drawFull();
  const err = h('div', { class: 'sb-note warn', hidden: true });
  const save = h('button', {
    class: 'sb-btn primary', onclick: async () => {
      const form = {
        mail: [...mailPick],
        ...(m ? { id: m.id } : {}), name: name.value, department: dept.value, accountId: account.value, model: model.value, fallbackModel: fallbackModel.value,
        role: roleForm(),
        skillPacks: Object.fromEntries([...packPick].filter(([, v]) => v !== 'inherit').map(([id, v]) => [id, v === 'on'])),
        tools: [...toolPick],
        leanMcp: leanMcp.checked,
        avatar: avatarState.avatar,
        approval: approval.value, deny: [...denyPick], fullOk: [...fullPick],
        projects: all.checked ? 'all' : boxes.filter((b) => b.checked).map((b) => b.value),
      };
      save.disabled = true;
      const r = await c.save(form);
      save.disabled = Boolean(c.hasBadFields?.());
      if (r?.ok) { c.closeModal(); await ps?.apply(r.member.id); await c.reload?.(); return; }   // reload after apply: the draft is on the member only then
      err.textContent = t(`staff.error.${['name', 'role', 'name-used', 'too-many'].includes(r?.error) ? r.error : 'failed'}`);
      err.hidden = false;
    },
  }, t('sidebar.save'));
  c.bindSave?.(save);
  const remove = m ? h('button', {
    class: 'sb-btn sb-warn', onclick: async () => {
      if (!confirm(t('staff.removeConfirm', { name: m.name }))) return;
      const r = await c.remove(m.id);
      if (r?.ok) c.closeModal();
    },
  }, t('staff.remove')) : null;
  c.openModal(m ? t('staff.editTitle', { name: m.name }) : t('staff.addTitle'), [
    field(t('staff.avatar'), avatarPicker({ h, t, state: avatarState, initials: initials(m?.name || '') }), t('staff.avatarHint')),
    field(t('staff.name'), name),
    field(t('staff.role'), role), roleBox,
    field(t('staff.department'), dept, t('staff.departmentHint')), deptList,
    field(t('staff.account'), account, t('staff.accountHint')),
    field(t('staff.model'), model, t('staff.modelHint')),
    field(t('staff.fallbackModel'), fallbackModel, t('staff.fallbackModelHint')),
    field(t('staff.projects'), scope, t('staff.projectsHint')),
    field(t('staff.approvalMode'), approval, t('staff.approvalHint')), fullBox,
    field(t('staff.toolLimits'), denyBox, t('staff.toolLimitsHint')),
    field(t('staff.mail'), mailBox, t('staff.mailHint')),
    ...(ps ? [h('div', { class: 'sb-field sb-staff-personal' }, h('span', { class: 'sb-field-label' }, t('staff.personal')), ...ps.controls,
      h('span', { class: 'sb-field-hint' }, t(ps.exists ? 'staff.personalHint' : 'staff.personalHintNew')), personalMail)] : []),
    h('div', { class: 'sb-field-hint' }, t('staff.applyNote')),
    err,
  ], [remove, h('button', { class: 'sb-btn', onclick: () => c.closeModal() }, t('sidebar.cancel')), save], 'sb-modal-form');
  requestAnimationFrame(() => name.focus());
}
