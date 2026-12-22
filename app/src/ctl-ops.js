'use strict';
// Pure / injectable pieces of the phone's and the desktop's close, stop and desk-start paths, so they can be tested without Electron.

/**
 * Which tab a stop-task targets. `task` is a session id (sid), a pty id of the project, or the id of a running worker of the project.
 * A stale id matches nothing and answers 'not-found': it never falls back to another session.
 * @param {{ task: any, openSessions: { sid: string, pid: string }[], tabs: { pid: string, workerIds?: string[] }[] }} o
 * @returns {{ only?: string, error?: "not-found" }}
 */
function resolveStopTarget({ task, openSessions, tabs }) {
  const hit = (openSessions || []).find((o) => o.sid === task);
  if (hit) return { only: hit.pid };
  const byPid = (tabs || []).find((x) => x.pid === task);
  if (byPid) return { only: byPid.pid };
  const owner = (tabs || []).find((x) => Array.isArray(x.workerIds) && x.workerIds.includes(task));
  return owner ? { only: owner.pid } : { error: 'not-found' };
}

/**
 * Closes a project's main tab (desktop button and phone close share this): its session goes to Closed, the pty dies, every
 * per-tab map is cleared, the saved session id is blanked so a restart starts fresh instead of resuming it.
 * deps: { P, getState, setState, commit, rememberClosed, killPty, lastSid, forgetRevive, perProjectMaps, attachedFiles, asleep }
 */
function closeMainTab(deps, p) {
  const { P } = deps;
  deps.rememberClosed(p, { n: P.MAIN_TAB, dir: p.dir });
  deps.killPty(p.id);
  deps.lastSid.delete(p.id);
  deps.forgetRevive(p.id);   // pty:restart must not revive the closed session
  for (const m of deps.perProjectMaps) m.delete(p.id);
  deps.attachedFiles.forget(p.id);
  deps.asleep.set(p.id, {});   // asleep {} = start fresh: the next wake opens a new session, not the closed one
  deps.setState(P.setDeskSession(deps.getState(), p.id, P.MAIN_TAB, ''));   // a restart must not resume it (startMissing -> pickResume)
  deps.setState(P.setMainClosed(deps.getState(), p.id, true));   // v3.217 with other tabs open, tab 1 leaves the strip
  deps.commit(deps.getState());
}

/**
 * A phone's first prompt to a team member's desk: the desk is opened, then the text goes through the same queue as every
 * phone message (busy or locked -> 'queued', never a lost 'failed'), always as a fresh session.
 * deps: { openDesk, submit, mention } (mention only with `paths`)
 */
async function deskStart(deps, projectId, staffId, text, { late, delivered, paths } = /** @type {{ late?: any, delivered?: any, paths?: string[] }} */ ({})) {
  // a phone's saved files reach the desk the way the desktop composer sends them: mentioned as @paths after the text
  if (paths && paths.length) text = [text, ...paths.map(deps.mention)].join(' ');
  const d = await deps.openDesk(projectId, staffId);
  if (!d || !d.ok) return 'failed';
  const meta = { fresh: true };   // the phone's late/delivered callbacks tell it when a queued message is delivered or dropped
  if (late) meta.late = late;
  if (delivered) meta.delivered = delivered;
  return deps.submit(d.id, text, meta);
}

const NEW_SESSION_MAX_TABS = 8;
const NEW_SESSION_GAP_MS = 3000;
/**
 * Abuse guard of a phone's new-session: at most NEW_SESSION_MAX_TABS open tabs per project (the main tab counts) and one
 * new session per device per NEW_SESSION_GAP_MS. `last` is a Map device → timestamp, updated only when allowed.
 * @returns {'ok' | 'open-cap' | 'rate-limited'}
 */
function newSessionGate(openTabs, device, now, last) {
  if (openTabs >= NEW_SESSION_MAX_TABS) return 'open-cap';
  const key = String(device || '');
  const prev = last.get(key);
  if (prev !== undefined && now - prev < NEW_SESSION_GAP_MS) return 'rate-limited';
  last.set(key, now);
  return 'ok';
}

module.exports = { resolveStopTarget, closeMainTab, deskStart, newSessionGate };
