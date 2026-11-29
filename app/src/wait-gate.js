// Whether a project's "waiting for permission" state is real (pure; tested with node --test).
//
// The hook records `waiting` when a permission dialog opens and clears it when the call is answered. A project that
// runs with Skip permissions never opens a dialog for the person, and Claude's pid-file status 'waiting' is no sign of
// one either: the badge, the notification and the status a paired machine shows must stay quiet for it. Auto-approve
// alone is NOT such a case: what it cannot answer still waits for the person (the hook records only that).
'use strict';

/**
 * One tab runs in bypass mode only when it was STARTED with Skip permissions (skipStarted). The project's switch alone
 * proves nothing: turning it on restarts idle tabs only, so a busy tab (or one with a dialog already open) keeps asking.
 */
const skipsPrompts = ({ startedSkip = false } = {}) => startedSkip === true;

/** A project's tabs (list of per-tab startedSkip flags): all of them skip, and at least one runs. */
const tabsAllSkip = (flags) => Array.isArray(flags) && flags.length > 0 && flags.every((f) => f === true);

/** A protected-path dialog (.git, .claude) opens even under Skip permissions: the plugin records it with guard 'path'. */
const isPathGuard = (w) => Boolean(w) && (w.guard === 'path' || (Array.isArray(w.open) && w.open.some((o) => o && o.guard === 'path')));

/** office projects → the same list with `waiting` cleared for every project whose name is in skipNames (a Set or array); a path-guard wait stays. */
function gateOffice(projects, skipNames) {
  const skip = skipNames instanceof Set ? skipNames : new Set(skipNames || []);
  if (!Array.isArray(projects) || !skip.size) return projects;
  return projects.map((p) => (p && p.waiting && skip.has(p.name) && !isPathGuard(p.waiting) ? { ...p, waiting: null } : p));
}

/** A live tab status ('approval' | 'working' | 'idle' | undefined): under skip an 'approval' is a running turn, unless the dialog is a path guard (guard: 'path' or a wait/ask carrying it). */
const gateLive = (status, skips, guard) => (skips && status === 'approval' && !(guard === 'path' || isPathGuard(guard)) ? 'working' : status);

/** A GUI tab's guard: claude only sends can_use_tool when it truly needs an answer (even under Skip permissions), so any open ask is real and stays visible. */
const guiGuard = (asks) => (Array.isArray(asks) && asks.length > 0 ? 'path' : undefined);

module.exports = { skipsPrompts, tabsAllSkip, gateOffice, gateLive, isPathGuard, guiGuard };
