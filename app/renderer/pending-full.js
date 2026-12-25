/**
 * A Full access pick the session could not take yet (turn running, unsent draft, background agents): kept and retried
 * on later chat updates until it is applied once or cancelled. `apply` resolves to the answer of the setting request.
 */
export function createPendingFull(/** @type {() => unknown} */ apply) {
  let pending = false;
  let inFlight = false;
  return {
    get pending() { return pending; },
    set() { pending = true; },
    cancel() { pending = false; },
    /** Call on every chat update with no turn running; only one request is in flight at a time. */
    async retry() {
      if (!pending || inFlight) return false;
      inFlight = true;
      try {
        if (await apply() === 'busy') return false;
        pending = false;
        return true;
      } finally { inFlight = false; }
    },
  };
}
