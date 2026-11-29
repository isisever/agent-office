// Whether a project's "waiting for permission" state is real (pure; tested with node --test).
//
// The hook records `waiting` when a permission dialog opens and clears it when the call is answered. A project that
// runs with Skip permissions never opens a dialog for the person, and Claude's pid-file status 'waiting' is no sign of
// one either: the badge, the notification and the status a paired machine shows must stay quiet for it. Auto-approve
// alone is NOT such a case: what it cannot answer still waits for the person (the hook records only that).
'use strict';

/** The project's tabs run in bypass mode: skip switch on, or a running tab started with it (skipStarted). */
const skipsPrompts = ({ skip = false, startedSkip = false } = {}) => skip === true || startedSkip === true;

/** office projects → the same list with `waiting` cleared for every project whose name is in skipNames (a Set or array). */
function gateOffice(projects, skipNames) {
  const skip = skipNames instanceof Set ? skipNames : new Set(skipNames || []);
  if (!Array.isArray(projects) || !skip.size) return projects;
  return projects.map((p) => (p && p.waiting && skip.has(p.name) ? { ...p, waiting: null } : p));
}

/** A live tab status ('approval' | 'working' | 'idle' | undefined): under skip an 'approval' is a running turn. */
const gateLive = (status, skips) => (skips && status === 'approval' ? 'working' : status);

module.exports = { skipsPrompts, gateOffice, gateLive };
