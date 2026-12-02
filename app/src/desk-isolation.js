'use strict';
// Desk isolation (Office Team phase 2): deny rules so a member's desk cannot read or edit the folders of the other
// registered projects, the app's state file or the account's ~/.claude.json. Best effort: a Bash command can still
// reach those files through variables, globs or another program (residual risk, accepted and documented).
const path = require('path');

const FILE_TOOLS = ['Read', 'Edit', 'Write', 'NotebookEdit'];
const fwd = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const isAbs = (p) => typeof p === 'string' && (path.posix.isAbsolute(p) || path.win32.isAbsolute(p));
const inside = (child, parent) => child === parent || child.toLowerCase().startsWith(`${parent.toLowerCase()}/`);
/** Claude Code path rule: `//abs` for an absolute path, `/abs` would be relative to the settings root. @param {string} p */
const rulePath = (p) => (p.startsWith('/') ? `/${p}` : `//${p}`);

/**
 * @param {{ projects?: Array<{ id: string, dir?: string }>, selfDirs?: string[], selfId?: string, userDataDir?: string, home?: string }} o
 * @returns {string[]} permission deny rules (unique, stable order)
 */
function isolationRules({ projects = [], selfDirs = [], selfId = '', userDataDir = '', home = '' } = {}) {
  const mine = selfDirs.filter(isAbs).map(fwd);
  const rules = [];
  const folder = (dir) => {
    const d = fwd(dir);
    for (const t of FILE_TOOLS) rules.push(`${t}(${rulePath(d)}/**)`);
    if (!/[()]/.test(d)) rules.push(`Bash(*${d}*)`);   // a parenthesis would break the rule syntax
  };
  const file = (f) => {
    const d = fwd(f);
    for (const t of FILE_TOOLS) rules.push(`${t}(${rulePath(d)})`);
    if (!/[()]/.test(d)) rules.push(`Bash(*${d}*)`);
  };
  for (const p of Array.isArray(projects) ? projects : []) {
    if (!p || p.id === selfId || !isAbs(p.dir)) continue;
    const d = fwd(p.dir);
    if (d === '' || d === '/') continue;
    if (mine.some((m) => inside(m, d) || inside(d, m))) continue;   // nested in (or around) the desk's own folder: never lock the desk out
    folder(d);
  }
  if (isAbs(userDataDir)) { const u = fwd(userDataDir); file(`${u}/state.json`); file(`${u}/state.json.bak`); }
  if (isAbs(home)) file(`${fwd(home)}/.claude.json`);
  return [...new Set(rules)];
}

/** Merges rules into a settings JSON string's permissions.deny. @param {string | null} json @param {string[]} rules */
function withIsolation(json, rules) {
  let obj = {};
  try { obj = json ? JSON.parse(json) : {}; } catch { obj = {}; }
  if (!rules.length) return json;
  const perms = obj.permissions && typeof obj.permissions === 'object' ? obj.permissions : {};
  return JSON.stringify({ ...obj, permissions: { ...perms, deny: [...new Set([...(Array.isArray(perms.deny) ? perms.deny : []), ...rules])] } });
}

module.exports = { isolationRules, withIsolation };
