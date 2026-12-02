// Studio's Team page, Members tab (contract v3.124): a card per member grouped by department, with initials, name,
// role, department, account, allowed projects, skill packs and the live state (idle, working, needs you) with the
// open desks. Open desk picks one of the member's projects (the Office's desk path); Edit opens the Office's own
// member popup as a side sheet (every field, its save and main's checks); Remove asks first, then staff:remove.

import { icon } from './studio-icons.js';
import { fillAvatar } from './avatar-view.js';
import { memberCards } from '../src/studio-team-page.mjs';
import { resolveScope, SCOPE_KEY, projectMembers, groupByProject } from '../src/team-view.mjs';

/** @param {import('./studio-team.js').TeamView} v */
export function drawMembers(v) {
  const { el, t, td, lang, hooks, dept, state } = v;
  /** @type {{ picking: string, error: Record<string, string> }} */
  const s = state.members || (state.members = { picking: '', error: {} });
  const staff = Array.isArray(td.staff) ? td.staff : [];
  const stateText = (/** @type {string} */ x) => (x === 'needs' ? t('studio.teamPage.stateNeeds') : x === 'working' ? t('studio.teamPage.stateWorking') : x === 'asleep' ? t('studio.teamPage.stateAsleep') : t('studio.teamPage.stateIdle'));
  // adding a member: the page header's "+ Add team member" (the member form) or the Roles gallery's Hire
  // the scope: this project's team (default while a project is current) or everyone grouped by project
  const cur = (td.projects || []).find((/** @type {any} */ p) => p.id === hooks.currentProject()) || null;
  /** @type {string} */
  let saved = '';
  try { saved = localStorage.getItem(SCOPE_KEY) || ''; } catch { /* storage unavailable */ }
  const scope = resolveScope(state.scope || saved, Boolean(cur));
  const setScope = (/** @type {string} */ to) => {
    state.scope = to;
    try { localStorage.setItem(SCOPE_KEY, to); } catch { /* storage unavailable */ }
    v.redraw();
  };
  const seg = (/** @type {string} */ id, /** @type {string} */ label) => el('button', { class: `st-team-seg${scope === id ? ' on' : ''}`, type: 'button', 'aria-pressed': String(scope === id), onclick: () => setScope(id) }, label);
  const shown = scope === 'project' && cur ? projectMembers(staff, td.projects, cur.id) : staff;
  const head = el('div', { class: 'st-team-toolbar' },
    cur ? el('div', { class: 'st-team-scope', role: 'group', 'aria-label': t('studio.teamPage.scope') }, seg('project', t('studio.teamPage.scopeProject', { name: cur.name || cur.id })), seg('all', t('studio.teamPage.scopeAll'))) : null,
    el('span', { class: 'st-team-count' }, t('studio.teamPage.count', { n: shown.length })));
  if (!staff.length) {
    return [el('div', { class: 'st-team-empty' },
      el('span', { class: 'st-team-empty-icon', 'aria-hidden': 'true' }, icon('team', 28)),
      el('h2', {}, t('studio.teamPage.noMembersTitle')),
      el('p', {}, t('studio.teamPage.noMembersText')),
      el('button', { class: 'st-set-btn primary', type: 'button', onclick: () => v.go('roles') }, t('studio.teamPage.browseRoles')))];
  }
  const cards = new Map(memberCards({ staff, presets: td.presets, desks: td.desks, projects: td.projects, waiting: hooks.waiting(), lang, accounts: hooks.accounts() }).flatMap((g) => g.members).map((m) => [m.id, m]));
  const cardsOf = (/** @type {any[]} */ list) => list.map((m) => cards.get(m.id)).filter(Boolean);
  const line = (/** @type {string} */ ic, /** @type {string} */ label, /** @type {string} */ text) => (text ? el('div', { class: 'st-team-line', title: `${label}: ${text}` }, icon(ic, 12), el('span', {}, text)) : null);

  function card(/** @type {ReturnType<typeof memberCards>[number]['members'][number]} */ m) {
    const projects = m.allProjects ? t('staff.allProjects') : m.projects.map((p) => p.name).join(', ') || t('studio.teamPage.noProjects');
    const picking = s.picking === m.id;
    const err = s.error[m.id] || '';
    const deskBtn = el('button', { class: 'st-set-btn', type: 'button', 'aria-expanded': String(picking), disabled: !m.projects.length || undefined, onclick: () => {
      if (m.projects.length === 1) { hooks.openDesk(m.projects[0].id, m.id); return; }
      s.picking = picking ? '' : m.id;
      v.redraw();
    } }, t('studio.teamPage.openDesk'));
    const remove = el('button', { class: 'st-set-btn warn', type: 'button', onclick: async () => {
      if (!confirm(t('staff.removeConfirm', { name: m.name }))) return;
      const r = await hooks.remove(m.id);
      if (r?.ok) delete s.error[m.id]; else s.error[m.id] = r?.error === 'unknown' ? t('studio.teamPage.removeGone') : v.errorText(r?.error);
      v.redraw();
    } }, t('studio.teamPage.remove'));
    return el('div', { class: 'st-team-card st-team-member', 'data-id': m.id },
      el('div', { class: 'st-team-card-top' },
        (() => { const a = el('span', { class: 'st-avatar st-team-avatar', 'aria-hidden': 'true' }); fillAvatar(a, m.avatar, m.initials, 34); return a; })(),
        el('span', { class: 'st-team-card-name' }, m.name, el('span', { class: 'st-team-card-sub' }, m.role)),
        el('span', { class: `st-team-state ${m.state}`, title: stateText(m.state) }, el('span', { class: `st-member-state ${m.state}` }), stateText(m.state))),
      line('team', t('staff.department'), m.department ? dept(m.department) : ''),
      line('user', t('staff.account'), m.account || t('staff.projectAccount')),
      line('folder', t('staff.projects'), projects),
      m.skillPacks.length ? el('div', { class: 'st-team-chips' }, ...m.skillPacks.map((p) => el('span', { class: 'st-team-chip' }, p))) : null,
      m.desks.length ? el('div', { class: 'st-team-desks' }, ...m.desks.map((d) => el('button', { class: 'st-team-desk', type: 'button', title: stateText(d.state), onclick: () => hooks.openDesk(d.projectId, m.id) },
        el('span', { class: `st-member-state ${d.state}` }), el('span', {}, d.name)))) : null,
      picking ? el('div', { class: 'st-team-pick', role: 'menu' }, el('span', { class: 'st-team-label' }, t('studio.teamPage.pickProject')),
        ...m.projects.map((p) => el('button', { class: 'st-team-desk', type: 'button', role: 'menuitem', onclick: () => { s.picking = ''; hooks.openDesk(p.id, m.id); } }, icon('folder', 12), el('span', {}, p.name)))) : null,
      err ? el('div', { class: 'st-team-error', role: 'alert' }, err) : null,
      el('div', { class: 'st-team-actions' }, remove, el('button', { class: 'st-set-btn', type: 'button', onclick: () => hooks.editMember(m.member) }, t('studio.teamPage.edit')), deskBtn));
  }
  const section = (/** @type {string} */ title, /** @type {any[]} */ list) => [
    el('h2', { class: 'st-team-group' }, title, el('span', { class: 'st-team-group-n' }, String(list.length))),
    el('div', { class: 'st-team-grid' }, ...cardsOf(list).map(card)),
  ];
  if (scope === 'project') {
    return [head, ...(shown.length ? [el('div', { class: 'st-team-grid' }, ...cardsOf(shown).map(card))] : [el('p', { class: 'st-team-none' }, t('studio.teamPage.noneHere'))])];
  }
  return [head, ...groupByProject(staff, td.projects).flatMap((g) => section(
    g.kind === 'project' ? g.name : g.kind === 'everywhere' ? t('staff.allProjects') : t('studio.teamPage.unassigned'), g.members))];
}
