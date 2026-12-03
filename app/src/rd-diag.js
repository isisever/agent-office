'use strict';
// Remote desktop diagnostics shared by the host and the viewer: a size-capped debug log (link/rd-debug.log), the viewer's
// config replay buffer and the "no video yet" watchdog. No frame data and no keystrokes are ever logged.
const path = require('path');
const fs = require('fs');

const DEBUG_MAX_BYTES = 512 * 1024;
const NO_VIDEO_MS = 12000;   // viewer: no video config / first frame within this long -> visible error
const HOST_CONFIG_MS = 10000;   // host: the capture window must announce its encoder within this long

/** rdLog(side, event, fields) appends one line to <dir>/rd-debug.log (mode 0600, rotated to .1 at maxBytes). Never throws. */
function debugLogger(dir, maxBytes = DEBUG_MAX_BYTES) {
  const file = path.join(dir, 'rd-debug.log');
  return (side, event, fields = {}) => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, `${file}.1`); } catch { /* no file yet */ }
      fs.appendFileSync(file, `${new Date().toISOString()} ${side} ${event} ${JSON.stringify(fields)}\n`, { mode: 0o600 });
    } catch { /* best effort */ }
  };
}

/**
 * Holds the last video config until the viewer page says it is listening, then replays it once; later configs go straight through.
 * Fixes the race where the host's config arrives before the page registered its listener.
 */
function createConfigReplay(sendToPage) {
  let cfg = null; let ready = false;
  return {
    onConfig(c) { cfg = c; if (ready) sendToPage(c); },
    pageReady() { ready = true; if (cfg) sendToPage(cfg); },
    last: () => cfg,
  };
}

/** One-shot timer: fires onTimeout(stage) unless done() was called. stage is 'no-config' until noteConfig() was called, then 'no-frame'. */
function createVideoWatchdog({ ms = NO_VIDEO_MS, onTimeout, setT = setTimeout, clearT = clearTimeout }) {
  let stage = 'no-config'; let finished = false;
  let timer = setT(() => { timer = null; if (!finished) { finished = true; onTimeout(stage); } }, ms);
  timer?.unref?.();
  return {
    noteConfig() { stage = 'no-frame'; },
    done() { finished = true; if (timer) { clearT(timer); timer = null; } },
    get finished() { return finished; },
  };
}

module.exports = { debugLogger, createConfigReplay, createVideoWatchdog, NO_VIDEO_MS, HOST_CONFIG_MS };
