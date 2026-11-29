// Project groups (contract v3.86): the PROJECTS list shown under group headings. Pure, shared by the renderer
// (sidebar.js draws it, app.js numbers ⌘1-9 in the same order); tested in test/project-groups.test.mjs.
// A project's `group` is a name the person gives (state.json, ≤ 40 characters); no group = the top of the list, without
// a heading. Members' personal workspaces (`staffOwner`, v3.83 amendment) are never in the list: they open from the
// member's card.

export const GROUP_MAX = 40;

/** A group name as kept: one line, trimmed, ≤ GROUP_MAX characters; '' for none. */
export function cleanGroup(name) {
  // eslint-disable-next-line no-control-regex
  return typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, GROUP_MAX) : '';
}

/** The projects the list shows (no personal workspaces, no HQ), in their order. */
export const listed = (projects) => (Array.isArray(projects) ? projects : []).filter((p) => p && !p.staffOwner && !p.hq);

/**
 * The list in groups → [{ name, projects }]: the ungrouped ones first (name ''), then each group by name (case and
 * Turkish letters ignored), projects keeping their own order inside a group.
 */
export function groupProjects(projects) {
  const free = [];
  const by = new Map();
  for (const p of listed(projects)) {
    const g = cleanGroup(p.group);
    if (!g) { free.push(p); continue; }
    const k = g.toLocaleLowerCase('tr');
    if (!by.has(k)) by.set(k, { name: g, projects: [] });
    by.get(k).projects.push(p);
  }
  const named = [...by.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr', { sensitivity: 'base' }));
  return [...(free.length ? [{ name: '', projects: free }] : []), ...named];
}

/** The list's order as shown (⌘1-9 follow it). */
export const shownOrder = (projects) => groupProjects(projects).flatMap((g) => g.projects);

/** The group names in use, as shown. */
export const groupNames = (projects) => groupProjects(projects).map((g) => g.name).filter(Boolean);

// --- group colors (contract v3.182): an optional decoration the person picks per group. state.groupColors maps
// groupKey(name) -> a color id; a group has no entity, so the key is the group name lowercased (Turkish-insensitive).
export const GROUP_COLORS = Object.freeze(['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']);

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
/** A valid stored color: a preset id (kept as is) or a #rrggbb hex (lowercased); '' for anything else. */
export function normalizeGroupColor(v) {
  return typeof v === 'string' ? (GROUP_COLORS.includes(v) ? v : HEX_COLOR.test(v) ? v.toLowerCase() : '') : '';
}
/** The CSS color of a stored group color: the theme variable of a preset, the hex itself, or '' for none. */
export function groupCss(v) {
  const c = normalizeGroupColor(v);
  return !c ? '' : c.startsWith('#') ? c : `var(--grp-${c})`;
}

/** The key a group's color is kept under: the clean name, lowercased for Turkish; '' for no group. */
export function groupKey(name) {
  return cleanGroup(name).toLocaleLowerCase('tr');
}

/**
 * Needs-you tint fade: which ids newly became needs-you (or are still inside the fade window) so only they animate.
 * @param {Map<string, number>} seen id -> time it was first seen needing you @param {Iterable<string>} ids needing you now
 * @returns {{ seen: Map<string, number>, fresh: Set<string> }}
 */
export function trackNeedsFade(seen, ids, now, ttl = 700) {
  const next = new Map();
  const fresh = new Set();
  for (const id of ids) {
    const at = seen.has(id) ? /** @type {number} */ (seen.get(id)) : now;
    next.set(id, at);
    if (now - at < ttl) fresh.add(id);
  }
  return { seen: next, fresh };
}
