/**
 * Applies a settings popup's draft (key -> async setter) on Save. Pure logic, no DOM and no IPC.
 * The account goes first and every setter is awaited before the next one starts: main's setters each read and write
 * the project's state, so a setter that runs while the account move is still in flight overwrites the new account.
 * @param {Map<string, () => unknown>} map
 * @param {(e: unknown) => void} [onError]
 */
export async function applyDraft(map, onError = (e) => globalThis.console.error(e)) {
  const fns = [...map.entries()].sort((a, b) => (a[0] === 'account' ? -1 : 0) - (b[0] === 'account' ? -1 : 0)).map((x) => x[1]);
  for (const fn of fns) { try { await fn(); } catch (e) { onError(e); } }
}
