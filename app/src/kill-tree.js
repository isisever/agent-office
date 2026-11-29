// Ends a child process and everything it started (contract: Windows parity).
// POSIX: the child leads its own process group (spawned detached), so a negative pid reaches the whole group.
// Windows: there are no process groups, and the child is often a cmd.exe shim in front of claude, so
// `taskkill /pid N /T /F` (no shell) ends the shim and the tree under it.
// No Electron; the platform and the exec function are injected so tests run anywhere.
'use strict';
const { execFile } = require('child_process');

/** The taskkill arguments that end a pid and its whole tree. */
const taskkillArgs = (pid) => ['/pid', String(pid), '/T', '/F'];

/**
 * @param {{ pid?: number, exitCode?: number | null, signalCode?: string | null, kill?: (signal?: string) => any } | null | undefined} child
 * @param {{ platform?: string, signal?: string, exec?: Function, killGroup?: (pid: number, signal: string) => void }} [opts]
 *   exec: child_process.execFile (a test passes a fake); killGroup: process.kill (a test passes a fake)
 * @returns {'taskkill' | 'group' | 'child' | 'none'} what was used
 */
function killTree(child, { platform = process.platform, signal = 'SIGKILL', exec = execFile, killGroup = process.kill } = {}) {
  if (!child) return 'none';
  // Already exited: the pid may have been reused, so never signal it (taskkill would hit an unrelated process).
  if (child.exitCode != null || child.signalCode != null) return 'none';
  const pid = child.pid;
  if (pid) {
    if (platform === 'win32') {
      try {
        const p = exec('taskkill', taskkillArgs(pid), { windowsHide: true }, () => {});
        p?.on?.('error', () => {});
        return 'taskkill';
      } catch { /* fall through to the child itself */ }
    } else {
      try { killGroup(-pid, signal); return 'group'; } catch { /* fall through to the child itself */ }
    }
  }
  try { child.kill?.(signal); return 'child'; } catch { return 'none'; }
}

module.exports = { killTree, taskkillArgs };
