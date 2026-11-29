'use strict';
// Tracks whether the screen is locked (fed by Electron's powerMonitor 'lock-screen' / 'unlock-screen' in main.js).
// Locking must never pause background work; the only thing that cannot work while locked is UI scripting
// (System Events clicks), so those callers ask isLocked() and fail fast instead of timing out.

let locked = false;

function setLocked(v) { locked = Boolean(v); }
function isLocked() { return locked; }

/** The error a UI-scripting adapter throws while the screen is locked (code 'screen-locked'). */
function lockedError(what = 'This action') {
  const e = /** @type {Error & { code?: string }} */ (new Error(`screen-locked: ${what} needs an unlocked screen (it clicks through the UI); unlock the Mac and try again`));
  e.code = 'screen-locked';
  return e;
}

module.exports = { setLocked, isLocked, lockedError };
