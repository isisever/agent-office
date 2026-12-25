/**
 * A Full access pick the session could not take yet (turn running, unsent draft, background agents, chat restarting):
 * kept and retried until it is applied once or cancelled. The visible chat calls retry() on its updates; a hidden one
 * gets no updates, so a slow timer runs instead. `apply` resolves to the answer of the setting request.
 */
export function createPendingFull(/** @type {() => unknown} */ apply, hiddenMs = 3000) {
  let pending = false;
  let inFlight = false;
  let hidden = false;
  let disposed = false;
  /** @type {any} */ let timer = null;
  async function retry() {
    if (!pending || inFlight) return false;
    inFlight = true;
    try {
      const r = await apply();
      if (r === 'busy' || r === 'not-running') return false;
      pending = false;
      return true;
    } finally { inFlight = false; sync(); }
  }
  /** The timer runs exactly while the chat is hidden with a pick pending. */
  function sync() {
    if (hidden && pending) timer ||= setInterval(() => { retry().catch((e) => console.error(e)); }, hiddenMs);
    else if (timer) { clearInterval(timer); timer = null; }
  }
  return {
    get pending() { return pending; },
    set() { pending = !disposed; sync(); },
    cancel() { pending = false; sync(); },
    setHidden(/** @type {boolean} */ value) { hidden = value; sync(); },
    /** The chat is destroyed: a late answer must not revive the pick. */
    dispose() { disposed = true; pending = false; sync(); },
    retry,
  };
}
