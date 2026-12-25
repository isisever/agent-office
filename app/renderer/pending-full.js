/** A Full access pick made while a turn is running: kept until the turn goes idle, then applied once. */
export function createPendingFull(/** @type {() => unknown} */ apply) {
  let pending = false;
  return {
    get pending() { return pending; },
    set() { pending = true; },
    cancel() { pending = false; },
    /** Call when a turn ends. */
    async turnEnded() {
      if (!pending) return false;
      pending = false;
      await apply();
      return true;
    },
  };
}
