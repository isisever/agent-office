'use strict';
// Group colors (contract v3.182), the state side: state.groupColors maps groupKey(name) -> a color id. CommonJS because
// src/projects.js (main process) uses it; the renderer-safe parts (GROUP_COLORS, groupKey) live in project-groups.mjs.
const GROUP_MAX = 40;
// eslint-disable-next-line no-control-regex
const cleanGroup = (n) => (typeof n === 'string' ? n.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, GROUP_MAX) : '');
const GROUP_COLORS = Object.freeze(['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']);
const groupKey = (name) => cleanGroup(name).toLocaleLowerCase('tr');
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
/** A valid stored color: a preset id (kept as is) or a #rrggbb hex (lowercased); '' for anything else. */
const normalizeGroupColor = (v) => (typeof v === 'string' ? (GROUP_COLORS.includes(v) ? v : HEX_COLOR.test(v) ? v.toLowerCase() : '') : '');

/** A cleaned `groupColors` map: only known color ids under non-empty keys. */
function cleanGroupColors(raw) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) { const c = normalizeGroupColor(v); if (k && c) out[k] = c; }
  return out;
}

/** The color id of a group by name ('' when none). @param {{ groupColors?: Record<string, string> }} state */
function colorOf(state, name) {
  const k = groupKey(name);
  const v = k && state && state.groupColors ? state.groupColors[k] : '';
  return normalizeGroupColor(v);
}

/** State with the group's color set; an unknown id or '' removes it. Same object when nothing changes. */
function setGroupColor(state, name, id) {
  const k = groupKey(name);
  if (!k) return state;
  const cur = cleanGroupColors(state.groupColors);
  const next = { ...cur };
  const c = normalizeGroupColor(id);
  if (c) next[k] = c; else delete next[k];
  if (JSON.stringify(next) === JSON.stringify(cur) && (state.groupColors !== undefined || !Object.keys(next).length)) return state;
  const { groupColors: _old, ...rest } = state;
  return Object.keys(next).length ? { ...rest, groupColors: next } : rest;
}

/** State without the colors of groups that have no member project. */
function pruneGroupColors(state) {
  if (!state.groupColors) return state;
  const used = new Set([...(state.projects || []).map((p) => groupKey(p.group)), ...Object.values(state.remoteGroups || {}).map((g) => groupKey(g))].filter(Boolean));   // v3.183 remote members count too
  const cur = cleanGroupColors(state.groupColors);
  const next = Object.fromEntries(Object.entries(cur).filter(([k]) => used.has(k)));
  if (Object.keys(next).length === Object.keys(state.groupColors).length) return state;
  const { groupColors: _old, ...rest } = state;
  return Object.keys(next).length ? { ...rest, groupColors: next } : rest;
}

/** State where the color of group `from` moves to group `to` ('' = the color is dropped). */
function moveGroupColor(state, from, to) {
  const id = colorOf(state, from);
  if (!id) return state;
  const k = groupKey(from);
  const { [k]: _gone, ...others } = cleanGroupColors(state.groupColors);
  const { groupColors: _old, ...rest } = state;
  const t = groupKey(to);
  const next = t ? { ...others, [t]: others[t] || id } : others;   // renaming into an existing group keeps its own color
  return Object.keys(next).length ? { ...rest, groupColors: next } : rest;
}


module.exports = { GROUP_COLORS, HEX_COLOR, normalizeGroupColor, groupKey, cleanGroupColors, colorOf, setGroupColor, pruneGroupColors, moveGroupColor };
