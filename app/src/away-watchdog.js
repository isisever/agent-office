// Detached Away mode watchdog (run with ELECTRON_RUN_AS_NODE=1): node away-watchdog.js <parent pid> <state file>.
// Locks the Mac for real when the parent dies while the state file still exists; exits when the file is removed.
'use strict';
const fs = require('fs');
const { realLock } = require('./away-failsafe.js');

const pid = Number(process.argv[2]);
const file = process.argv[3];
if (!Number.isInteger(pid) || pid <= 1 || !file) process.exit(2);

const alive = () => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const tick = setInterval(() => {
  if (!fs.existsSync(file)) { clearInterval(tick); process.exit(0); }   // disable() ran: authorized unlock
  if (alive()) return;
  clearInterval(tick);
  try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
  realLock().finally(() => process.exit(0));
}, 1000);
