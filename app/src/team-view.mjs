// Team scoping (pure, tested in test/team-view.test.mjs): which members the Team page and the sidebar's team list show
// for the current project, and how the page's "All projects" scope groups them. The staff data model is untouched.
import { allowedProjects } from './studio-team.mjs';

export const SCOPES = ['project', 'all'];
export const SCOPE_KEY = 'ao.teamScope';

/** The page's scope: the saved choice when valid, else "project" when a project is current, else "all". */
export function resolveScope(saved, hasProject) {
  if (!hasProject) return 'all';
  return SCOPES.includes(saved) ? saved : 'project';
}

/** True when the member may work on the project (the member's list holds it, or 'all'). */
export function worksOn(member, projects, projectId) {
  return allowedProjects(member, projects).some((p) => p.id === projectId);
}

/** The members who work on one project. */
export function projectMembers(staff, projects, projectId) {
  if (!projectId) return [];
  return (Array.isArray(staff) ? staff : []).filter((m) => worksOn(m, projects, projectId));
}

/**
 * The "All projects" grouping: one section per project in the Office's project order (members listed for it), then
 * "Everywhere" (members allowed on all projects) and "Unassigned" (no project). A member on several projects appears
 * in each of their sections. Sections without members are left out.
 * @returns {{ kind: 'project' | 'everywhere' | 'unassigned', id: string, name: string, members: any[] }[]}
 */
export function groupByProject(staff, projects) {
  const list = Array.isArray(staff) ? staff : [];
  const real = (projects || []).filter((p) => !p.hq && !p.staffOwner);
  const out = real.map((p) => ({
    kind: /** @type {const} */ ('project'), id: p.id, name: p.name || p.id,
    members: list.filter((m) => Array.isArray(m.projects) && m.projects.includes(p.id)),
  })).filter((g) => g.members.length);
  const everywhere = list.filter((m) => m.projects === 'all');
  if (everywhere.length) out.push({ kind: 'everywhere', id: '', name: '', members: everywhere });
  const none = list.filter((m) => m.projects !== 'all' && allowedProjects(m, projects).length === 0);
  if (none.length) out.push({ kind: 'unassigned', id: '', name: '', members: none });
  return out;
}

/** The sidebar's team list: the current project's members, plus the total for the "All (N)" link. */
export function sidebarTeam(staff, projects, projectId) {
  const total = Array.isArray(staff) ? staff.length : 0;
  return { members: projectMembers(staff, projects, projectId), total };
}
