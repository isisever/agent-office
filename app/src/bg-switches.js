'use strict';
// Chromium command-line switches that keep renderers (the hidden remote-desktop capture window, the link) running at
// full speed while the main window is minimized, hidden or covered. Must run before app 'ready'.
// Windows is the case that broke: native window occlusion tracking and renderer backgrounding treat a minimized
// window's renderers as hidden and starve their timers, so the viewer's stream stalled and the session dropped.
const DISABLE_FEATURES = ['CalculateNativeWinOcclusion'];
const SWITCHES = ['disable-renderer-backgrounding', 'disable-background-timer-throttling', 'disable-backgrounding-occluded-windows'];

/** @param {{ commandLine: { appendSwitch: (name: string, value?: string) => void } }} app */
function applyBackgroundSwitches(app) {
  for (const s of SWITCHES) app.commandLine.appendSwitch(s);
  app.commandLine.appendSwitch('disable-features', DISABLE_FEATURES.join(','));
}

module.exports = { applyBackgroundSwitches, DISABLE_FEATURES, SWITCHES };
