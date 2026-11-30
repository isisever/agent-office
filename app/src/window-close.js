'use strict';
// Close-vs-quit decision for the main window. On macOS closing the window only hides it (standard Mac behaviour):
// the app, its terminals, agents and links keep running, and a Dock click shows the same window again. A real quit
// (Cmd+Q, menu Quit, Dock Quit, shutdown, the updater) must still close it. Windows and Linux always close.

/** @param {{ platform: string, appQuitting?: boolean, quitting?: boolean, installing?: boolean, destroyed?: boolean }} s
 *  @returns {boolean} true: cancel the close and hide the window instead */
function shouldHideOnClose(s) {
  if (s.platform !== 'darwin') return false;
  if (s.destroyed) return false;
  return !(s.appQuitting || s.quitting || s.installing);
}

module.exports = { shouldHideOnClose };
