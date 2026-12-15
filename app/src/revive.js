// Reviving a session whose claude died mid-turn while the app kept running (pure functions, no Electron; node --test).
//
// src/resume.js covers a restart of the whole app: the interrupted marks in state.json are read at the next launch.
// It does not cover a claude that dies by itself while the app runs (killed after a sleep or lock, out of memory, a
// crash): onExit used to drop the mark ("claude ended on its own") and the tab sat on its exit message. The person
// pressed Enter, got `--continue` without a prompt, and the sub-agents that had been running stayed dead until they
// typed something. This module decides when such a tab restarts by itself and whether the carry-on prompt goes with it.

/** One short line, English (it goes to the model); same rules as resume.js prompts (no quotes or cmd.exe specials). */
const REVIVE_PROMPT = 'This session was restarted after it stopped while you were working. Resume only the unfinished work of this session: check your own task list and your own background agents, resume agents that stopped, and continue from where you left off. Do not pick up unrelated changes seen in git status or files.';

const REVIVE_WINDOW_MS = 10 * 60 * 1000;   // loop guard window
const REVIVE_MAX = 2;                      // automatic restarts of one tab within the window
const TYPING_QUIET_MS = 10 * 1000;         // input younger than this counts as the person typing

/**
 * Was the person typing into the tab? A draft in the prompt, or input within the last few seconds.
 * @param {{ draft?: boolean, inputAt?: number, now?: number }} o
 */
function isTyping({ draft = false, inputAt = 0, now = Date.now() } = {}) {
  return Boolean(draft) || (Number(inputAt) > 0 && now - Number(inputAt) < TYPING_QUIET_MS);
}

/** Did the process die (rather than exit on purpose)? @param {{ exitCode?: number|null, signal?: number|null }} o */
function died({ exitCode, signal } = {}) {
  const sig = Number(signal) || 0;
  return (exitCode !== 0 || sig !== 0) && sig !== 2;
}

/**
 * What to do when a tab's claude exited while the app runs.
 * hadMark: the tab was mid-turn (or had sub-agents running) at the last poll, so the interrupted mark was set.
 * A death is a non-zero exit code or a kill signal (node-pty reports a signal kill as exitCode 0 plus `signal`);
 * SIGINT (2) stays deliberate, like exit code 0 (/exit).
 * recent: timestamps of this tab's earlier automatic revives.
 * The restart happens whenever the work was cut off; the prompt only when the person is not typing (a prompt typed
 * over their draft would be sent as theirs).
 * @param {{ hadMark: boolean, exitCode: number|null|undefined, signal?: number|null, resume?: boolean, resumeWork?: boolean, typing?: boolean,
 *   recent?: number[], now?: number }} o
 * @returns {{ revive: boolean, prompt: boolean, reason: string }}
 */
function reviveDecision({ hadMark, exitCode, signal = 0, resume = true, resumeWork = true, typing = false, recent = [], now = Date.now() }) {
  if (!hadMark) return { revive: false, prompt: false, reason: 'idle' };
  if (resume === false || resumeWork === false) return { revive: false, prompt: false, reason: 'setting-off' };
  if (!died({ exitCode, signal })) return { revive: false, prompt: false, reason: 'deliberate-exit' };
  if (recent.filter((t) => now - t < REVIVE_WINDOW_MS).length >= REVIVE_MAX) return { revive: false, prompt: false, reason: 'loop-guard' };
  return { revive: true, prompt: !typing, reason: 'died-mid-turn' };
}

/** The timestamps still inside the loop-guard window, plus this one. @param {number[]} recent @param {number} now */
function noteRevive(recent, now) {
  return [...recent.filter((t) => now - t < REVIVE_WINDOW_MS), now];
}

/**
 * Tabs that were mid-turn at the last poll but whose process is gone (found after the machine wakes or the screen
 * unlocks, before the pty's own exit event arrives).
 * @param {Record<string, string>} marks @param {{ id: string, alive: boolean }[]} tabs
 */
function deadBusyTabs(marks, tabs) {
  return tabs.filter((t) => !t.alive && Object.prototype.hasOwnProperty.call(marks, t.id)).map((t) => t.id);
}

/**
 * The prompt for a manual restart (Enter after claude exited): only when that claude died mid-turn and the person is
 * not typing. Otherwise none, so an idle session restarts quietly.
 * @param {{ diedBusy: boolean, typing?: boolean, resume?: boolean, resumeWork?: boolean }} o @returns {string}
 */
function restartPrompt({ diedBusy, typing = false, resume = true, resumeWork = true }) {
  return diedBusy && !typing && resume !== false && resumeWork !== false ? REVIVE_PROMPT : '';
}

/** Does a refused revive keep the died-mid-turn note (so the manual restart still carries the prompt)? Only a revivable
 * death does: the loop guard stopped it, or it could not start; a deliberate exit or a setting off does not.
 * @param {string} reason */
function keepsDiedNote(reason) {
  return reason === 'died-mid-turn' || reason === 'loop-guard';
}

module.exports = { keepsDiedNote, died, REVIVE_PROMPT, REVIVE_WINDOW_MS, REVIVE_MAX, TYPING_QUIET_MS, isTyping, reviveDecision, noteRevive, deadBusyTabs, restartPrompt };
