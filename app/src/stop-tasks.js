// Stop tasks (desktop Studio buttons and the phone ops ctl-stop-task / ctl-stop-all). Pure; main.js does the writing.
// One mechanism only: a busy GUI tab is interrupted (tab.interrupt()), a busy terminal tab gets Esc. Background
// workers (sub-agents) live inside a session, so stopping a worker = interrupting the session that owns it.

/** @typedef {{ pid: string, gui: boolean, busy: boolean, workers?: number }} StopTab */

/** A tab has something to stop: its turn is busy, or it still has running background workers. */
const isRunning = (/** @type {StopTab} */ t) => Boolean(t && (t.busy || (t.workers || 0) > 0));

/** Number of running tasks in a project: busy turns plus running background workers. */
function runningCount(/** @type {StopTab[]} */ tabs) {
  let n = 0;
  for (const t of Array.isArray(tabs) ? tabs : []) n += (t.busy ? 1 : 0) + (t.workers || 0);
  return n;
}

/**
 * Tabs of ONE project to stop. `only` names a single tab (its pid); without it every running tab of the project.
 * @returns {{ pid: string, how: 'interrupt' | 'esc' }[]} empty: nothing to stop
 */
function stopPlan(/** @type {StopTab[]} */ tabs, /** @type {string | undefined} */ only) {
  const list = (Array.isArray(tabs) ? tabs : []).filter((t) => !only || t.pid === only);
  return list.filter(isRunning).map((t) => ({ pid: t.pid, how: /** @type {'interrupt' | 'esc'} */ (t.gui ? 'interrupt' : 'esc') }));
}

/** The text of the one confirmation dialog of "Stop all": the count is what the dialog states. */
const confirmCount = (/** @type {StopTab[]} */ tabs) => runningCount(tabs);

module.exports = { isRunning, runningCount, stopPlan, confirmCount };
