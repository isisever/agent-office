// Remote desktop Connect button logic shared by the Machines panel (renderer/machines.js) and Studio's sidebar rows.

/**
 * Remote desktop Connect state of a machine: 'ready' (enabled), 'update' (online but its app predates 'rd'), 'off' (offline or no bridge).
 * @param {any} m @param {any} api @returns {'ready' | 'update' | 'off'}
 */
export function rdConnectState(m, api) {
  if (!m?.online || typeof api?.link?.rdConnect !== 'function') return 'off';
  return m.caps?.includes('rd') ? 'ready' : 'update';
}
const RD_REASONS = ['off', 'paused', 'busy', 'no-screen-permission', 'no-accessibility', 'locked', 'rate-limited', 'not-allowed', 'offline', 'timeout'];
/** The machines.rdDeny.* suffix for a refusal from rdConnect (unknown reasons become 'error'). @param {any} r the rdConnect result */
export function rdDenyReason(r) { return RD_REASONS.includes(r?.reason) ? r.reason : 'error'; }

