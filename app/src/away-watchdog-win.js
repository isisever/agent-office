// Windows Away mode watchdog (run with ELECTRON_RUN_AS_NODE=1): away-watchdog-win.js --launch|--run <state dir>.
// --launch spawns the real watchdog detached and exits at once, so the watchdog has no live parent in the app's process
// tree ("End task" on Agent Office does not end it). --run is the watchdog itself (see runWatchdog in away-win.js).
'use strict';
const AW = require('./away-win.js');

const [mode, dir] = process.argv.slice(2);
if (!dir) process.exit(2);
if (mode === '--launch') {
  AW.spawnDetached(process.execPath, [__filename, '--run', dir]);
  setTimeout(() => process.exit(0), 200);
} else if (mode === '--run') {
  AW.runWatchdog(dir);
} else {
  process.exit(2);
}
