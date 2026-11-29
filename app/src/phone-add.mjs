// Add phone (ios-ctl): the pure decisions behind the "+ Add phone" button, so a click never ends in silence.
// Kept free of the DOM so a test can load it.

/**
 * Why the button cannot start a pairing right now (a reason shown beside it). Only a missing API now, or null when it can.
 * @param {any} view the link view @param {boolean} canInvite whether the preload offers link.invitePhone
 * @returns {string | null} a key under devices.phones.problem
 */
export function phoneAddBlocker(view, canInvite) {
  if (!canInvite) return 'unsupported';
  // An open pairing of the other kind (a device code, a join in progress) is NOT a blocker: link.invite() cancels it
  // first, so both flows can be started in any order and any number of times (the stale code just goes away).
  return null;
}

/**
 * What a finished click means: null when the QR can be shown, else the reason (a key under devices.phones.problem).
 * @param {any} result what link.invitePhone resolved with (null/undefined when it did not resolve)
 * @returns {string | null}
 */
export function phoneAddOutcome(result) {
  if (!result || typeof result !== 'object') return 'failed';
  const p = result.pairing;
  if (p && p.kind === 'controller' && p.code) return null;
  if (result.phoneError === 'failed' || result.phoneError === 'nocode') return result.phoneError;
  const err = result.phoneError || result.error;
  if (err && err !== 'off') return 'error';   // the panel's own error note names the cause (devices.error.<key>)
  return err === 'off' ? 'off' : 'nocode';
}
