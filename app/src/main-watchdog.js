'use strict';
// Main-loop watchdog (Windows only). A worker thread expects a heartbeat from the main thread every second. If none
// arrives for more than STALL_MS it appends `main-loop-stall` to exit.log (synchronously, from the worker, so it works
// while the main thread is frozen), and `main-loop-resume stalledMs=...` once heartbeats return.
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const BEAT_MS = 1000;
const STALL_MS = 3000;

/** Main thread: starts the worker and the heartbeat. Returns { stop } or null off Windows. */
function startMainWatchdog(logDir, platform = process.platform) {
  if (platform !== 'win32') return null;
  try {
    const worker = new Worker(__filename, { workerData: { logDir } });
    worker.on('error', () => { /* the watchdog is best effort */ });
    worker.unref();
    const timer = setInterval(() => { try { worker.postMessage('beat'); } catch { /* worker gone */ } }, BEAT_MS);
    timer.unref();
    return { stop() { clearInterval(timer); worker.terminate().catch(() => {}); } };
  } catch { return null; }
}

/** Worker body: pure enough to test with fake clocks. */
function runWatchdog({ log, now = Date.now, setTimer = setInterval, onBeat }) {
  let last = now(), stalledSince = 0, stalled = false;
  onBeat((t = now()) => {
    if (stalled) { log('main-loop-resume', { stalledMs: t - stalledSince }); stalled = false; }
    last = t;
  });
  return setTimer(() => {
    const t = now();
    if (!stalled && t - last > STALL_MS) { stalled = true; stalledSince = last; log('main-loop-stall', { sinceMs: t - last }); }
  }, BEAT_MS);
}

if (!isMainThread && workerData && workerData.logDir) {
  const { createExitLog } = require('./exit-log');
  const el = createExitLog(workerData.logDir);
  runWatchdog({ log: el.log, onBeat: (cb) => parentPort.on('message', () => cb()) });
}

module.exports = { startMainWatchdog, runWatchdog, BEAT_MS, STALL_MS };
