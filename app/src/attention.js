// Projects waiting for you and quota thresholds: pure functions (no Electron; tested with node --test).
//
// A project waits in two ways (contract v2.6):
// - 'permission': its session has an open permission prompt (the plugin's stats.waiting).
// - 'done': the manager was working, its turn ended with none of its agents still running, and the user hasn't
//   looked at that project yet. A turn that ends while background agents run is the boss waiting for its agents,
//   not for the user: the project stays busy until the boss is idle and no agent of it runs.
// Looking = the window is focused and the project is active. A looked-at project gets no notification, and 'done' clears.
//
// Tabs (contract v3.0): all of a project's tabs (same folder or git worktree) are that project.
// Sessions of tabs in the same folder already carry the project name; worktree sessions carry the folder name
// (`<repo>-wt-<n>`) and join their project via aliases { session name: project name }: if one is busy the project
// is busy, and the oldest open approval prompt is the project's approval. readOffice already merges with the same map;
// it is merged here too so that data read without the map is also counted correctly.

/**
  * prev: { busy: Map<id, boolean>, waits: Map<id, string>, done: Set<id> } (empty on the first call)
  * projects: state.projects; office: readOffice(...).projects (by name); seenId: the looked-at project or null
 * opts: { now, settleMs } settleMs > 0 holds a project that just went quiet busy for that long (main passes SETTLE_MS).
 * → { state, attention: Map<id, 'permission' | 'done'>, events: [{ kind, id, tool? }] }
 */
function nextAttention(prev, projects, office, seenId, aliases = null, { now = Date.now(), settleMs = 0 } = {}) {
  const byName = mergeAliases(office, aliases);
  const state = { busy: new Map(), waits: new Map(), done: new Set(), idle: new Map(), pending: false };
  const attention = new Map();
  const events = [];
  for (const proj of projects) {
    const p = byName.get(proj.name);
    const isSeen = proj.id === seenId;
    // busy = the boss works, any of its agents (running subagents) or a background shell still does
    const rawBusy = Boolean(p?.isBossBusy) || (p?.working || 0) > 0 || (p?.shells || 0) > 0;
    // The last agent or shell finishing ends the turn's work for a moment before the engine wakes the boss with the
    // task notification (the next turn starts a beat later). That gap is not the person's turn: the project stays busy
    // for settleMs after it went quiet, and 'done' fires only when it is still quiet then.
    const wasBusy = prev.busy.get(proj.id);
    let idleAt = rawBusy ? undefined : prev.idle?.get(proj.id);
    if (!rawBusy && idleAt === undefined && wasBusy) idleAt = now;
    const busy = rawBusy || (idleAt !== undefined && now - idleAt < settleMs);
    if (busy && !rawBusy) { state.idle.set(proj.id, idleAt); state.pending = true; }
    const wait = p?.waiting ? `${p.waiting.tool}@${p.waiting.since}` : '';
    const prevWait = prev.waits.get(proj.id);
    let done = prev.done.has(proj.id) && !busy && !isSeen;
    // the first read (no previous state) produces no notifications
    if (wait && prevWait !== undefined && wait !== prevWait && !isSeen) events.push({ kind: 'permission', id: proj.id, tool: p.waiting.tool });
    if (wasBusy && !busy && !wait && !isSeen && !p?.turnFailed) {
      done = true;
      events.push({ kind: 'done', id: proj.id });
    }
    // busy is recorded even when the entry vanished mid-settle, so the settle window can still end in 'done'
    if (p || busy) state.busy.set(proj.id, busy);
    if (p) state.waits.set(proj.id, wait);
    if (done) state.done.add(proj.id);
    if (wait) attention.set(proj.id, 'permission');
    else if (done) attention.set(proj.id, 'done');
  }
  return { state, attention, events };
}

/** office (readOffice().projects) → Map<project name, entry>; entries of aliased names merge into their project's. */
function mergeAliases(office, aliases) {
  const byName = new Map();
  for (const p of office || []) {
    const name = aliases?.[p.name] ?? p.name;
    const old = byName.get(name);
    if (!old) { byName.set(name, { ...p, name }); continue; }
    const waits = [old.waiting, p.waiting].filter(Boolean).sort((a, b) => a.since - b.since);
    byName.set(name, {
      ...old,
      working: (old.working || 0) + (p.working || 0),
      shells: (old.shells || 0) + (p.shells || 0),
      delivered: (old.delivered || 0) + (p.delivered || 0),
      isBossBusy: Boolean(old.isBossBusy || p.isBossBusy),
      ...(old.turnFailed || p.turnFailed ? { turnFailed: true } : {}),
      waiting: waits[0] || null,
    });
  }
  return byName;
}

/**
 * A GUI chat tab's live turn is work of its project, as the plugin's `isBossBusy` is for a terminal tab: without it a
 * project that only runs Studio chat turns never goes busy -> quiet, so it never earns a 'done' marker.
 * A project whose last GUI turn failed (error result, Stop, process exit) is flagged `turnFailed`: it is not 'done'.
 * @param {any[] | null} office @param {Set<string>} busyNames project names with a running GUI turn
 * @param {Set<string>} [failedNames] project names whose last GUI turn did not end normally
 */
function withBusy(office, busyNames, failedNames) {
  const failed = failedNames && failedNames.size ? failedNames : null;
  if ((!busyNames || !busyNames.size) && !failed) return office;
  const mark = (p) => ({ ...p, ...(busyNames?.has(p.name) ? { isBossBusy: true } : {}), ...(failed?.has(p.name) && !busyNames?.has(p.name) ? { turnFailed: true } : {}) });
  const out = (office || []).map(mark);
  for (const name of [...(busyNames || []), ...(failed || [])]) if (!out.some((p) => p.name === name)) out.push(mark({ name }));
  return out;
}

const emptyAttention = () => ({ busy: new Map(), waits: new Map(), done: new Set(), idle: new Map(), pending: false });

/** How long a project that went quiet stays busy before it counts as done (the boss's next turn follows a task notification). */
const SETTLE_MS = 6000;

// Quota warning thresholds (percent); the highest one is announced once.
const LEVELS = [95, 80];
const WINDOWS = ['fiveHour', 'sevenDay'];
const levelOf = (pct) => LEVELS.find((l) => pct >= l) || 0;

/**
  * usage: AccountUsage; alerted: Map<"<account>:<window>:<resetsAt>", level> (updated in place)
  * seed: if true, only marks (no warnings for old values at startup)
 * → [{ window, pct, level, resetsAt }]
 */
function usageAlerts(accountId, usage, alerted, { seed = false, now = Date.now() } = {}) {
  const out = [];
  for (const win of WINDOWS) {
    const w = usage?.[win];
    if (!w || !Number.isFinite(w.pct) || (w.resetsAt != null && w.resetsAt <= now)) continue;
    const level = levelOf(w.pct);
    if (!level) continue;
    const key = `${accountId}:${win}:${w.resetsAt ?? ''}`;
    if (level <= (alerted.get(key) || 0)) continue;
    alerted.set(key, level);
    if (!seed) out.push({ window: win, pct: Math.round(w.pct), level, resetsAt: w.resetsAt });
  }
  return out;
}

/**
 * v3.108 a GUI chat tab's open permission request is no plugin `waiting` (no dialog opens in a terminal): main passes
 * them here, by project name, and they count as the project's waiting (the oldest wins), so the badge and the
 * notification work as for a terminal tab. office is not changed; a project the office does not list yet is added.
 * @param {any[] | null} office @param {Map<string, { tool: string, since: number }>} waits
 */
function withWaits(office, waits) {
  if (!waits || !waits.size) return office;
  const out = (office || []).map((p) => {
    const w = waits.get(p.name);
    return w && (!p.waiting || w.since < p.waiting.since) ? { ...p, waiting: w } : p;
  });
  for (const [name, w] of waits) if (!out.some((p) => p.name === name)) out.push({ name, waiting: w });
  return out;
}

module.exports = { nextAttention, mergeAliases, withWaits, withBusy, emptyAttention, usageAlerts, LEVELS, SETTLE_MS };
