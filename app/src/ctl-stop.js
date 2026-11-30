// A phone's Stop (ctl-stop): which tabs of the project get an interrupt. Pure; main.js does the writing.
// Before this a Stop only reached the project's main tab when it was a GUI chat, so a terminal tab, or a busy
// second session of the project, answered 'not-running' and nothing stopped.

/**
 * @param {{ pid: string, gui: boolean, busy: boolean }[]} tabs the project's tabs, the addressed one first
 * @returns {{ pid: string, how: 'interrupt' | 'esc' }[]} empty: nothing to stop
 */
function stopTargets(tabs) {
  const list = Array.isArray(tabs) ? tabs : [];
  /** @type {{ pid: string, how: 'interrupt' | 'esc' }[]} */
  const busy = list.filter((x) => x.gui && x.busy).map((x) => ({ pid: x.pid, how: /** @type {const} */ ('interrupt') }));
  if (busy.length) return busy;
  const main = list[0];
  if (!main) return [];
  // no busy GUI turn: the addressed tab is stopped as it runs (a GUI interrupt is harmless when idle; a terminal gets Esc)
  return [{ pid: main.pid, how: main.gui ? 'interrupt' : 'esc' }];
}

module.exports = { stopTargets };
