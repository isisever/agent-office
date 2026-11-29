// Contract v3.x: what a COLLAPSED sidebar group shows for the projects hidden inside it.
// Pure: the per-project state comes from the same functions the project rows use, so the roll-up clears exactly
// when the rows' own indicators clear.
import { projectRowView, projectHeadState } from './studio-projects.mjs';
import { remoteState } from './studio-remote.mjs';

/** Highest priority first: waiting for the person > finished and unseen > working. */
export const ROLLUP_ORDER = ['waiting', 'done', 'working'];

/**
 * The state one project row shows, mapped to the roll-up vocabulary ('' = nothing to show).
 * @param {any} g a studioGroups() entry (local) or a remote group row (`remote: true`)
 * @returns {'waiting' | 'done' | 'working' | ''}
 */
export function rollupStateOf(g) {
  if (!g) return '';
  if (g.remote) {
    const s = remoteState(g);
    return s === 'needs' ? 'waiting' : s === 'working' ? 'working' : '';
  }
  const hs = projectHeadState(projectRowView(g), g);
  return hs === 'needs' || hs === 'needs-child' ? 'waiting' : hs === 'done' ? 'done' : hs === 'working' ? 'working' : '';
}

/**
 * Roll the hidden projects of a group up into one indicator.
 * @param {any[]} items the group's projects
 * @param {(g: any) => string} [stateOf] per-project state; defaults to the rows' own state
 * @returns {{ state: 'waiting' | 'done' | 'working' | '', count: number, counts: Record<string, number>, projects: { id: string, name: string, state: string }[] }}
 *   `count` = how many projects have the winning state (not the group's project count)
 */
export function groupRollup(items, stateOf = rollupStateOf) {
  const counts = { waiting: 0, done: 0, working: 0 };
  /** @type {{ id: string, name: string, state: string }[]} */
  const projects = [];
  for (const g of Array.isArray(items) ? items : []) {
    const state = stateOf(g);
    if (!(state in counts)) continue;
    counts[state] += 1;
    projects.push({ id: String(g.id ?? g.key ?? ''), name: String(g.name ?? ''), state });
  }
  projects.sort((a, b) => ROLLUP_ORDER.indexOf(a.state) - ROLLUP_ORDER.indexOf(b.state));
  const state = ROLLUP_ORDER.find((s) => counts[s] > 0) || '';
  return { state: /** @type {any} */ (state), count: state ? counts[state] : 0, counts, projects };
}

/**
 * The collapsed group that hides a project, if any (to expand it when a notification for that project is clicked).
 * @param {{ name: string, items: any[] }[]} sections @param {string} projectId @param {Set<string>} closedSections
 * @returns {string} the group name to open, '' when the project is visible or unknown
 */
export function groupToReveal(sections, projectId, closedSections) {
  for (const sec of Array.isArray(sections) ? sections : []) {
    if (sec.name && closedSections.has(sec.name) && sec.items.some((g) => g && g.id === projectId)) return sec.name;
  }
  return '';
}
