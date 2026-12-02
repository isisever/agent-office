'use strict';
// Windows only: makes sure the inbound allow rule "Agent Office P2P" exists, for the P2P link (HyperDHT/UDP). The
// installer (build/installer.nsh) adds it when it runs elevated; the per-user installer usually does not, so the app
// asks once, with one UAC prompt, the first time P2P is actually used (a device is paired or a permission is turned on).
// Same rule spec as installer.nsh: inbound allow, UDP, private + domain profiles (public stays closed).
// At most one attempt per app version; a declined UAC prompt is remembered and never repeated. Never throws.
const fs = require('node:fs');

const RULE_NAME = 'Agent Office P2P';

/** The netsh arguments of the add (shared text with installer.nsh). @param {string} program */
function addRuleArgs(program) {
  return `advfirewall firewall add rule name="${RULE_NAME}" dir=in action=allow program="${program}" enable=yes profile=private,domain protocol=UDP`;
}

/** PowerShell script that runs the add elevated (one UAC prompt) and exits non-zero when the prompt is declined. @param {string} program */
function elevatedScript(program) {
  const arg = addRuleArgs(program).replace(/'/g, "''");
  return `try { $p = Start-Process netsh -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '${arg}'; exit $p.ExitCode } catch { exit 1223 }`;
}

/** @param {string} script → the -EncodedCommand argument list (no quoting problems) */
function psArgs(script) {
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

/**
 * @param {{ platform?: string, exec: (file: string, args: string[]) => Promise<{ code: number }>, execPath: string, version: string,
 *   stateFile: string, fsApi?: any, log?: (msg: string) => void }} d  exec is injectable (tests); it must resolve, never reject
 * @returns {{ ensure: () => Promise<'noop'|'present'|'added'|'declined'|'skipped'> }}
 */
function createWinFirewall(d) {
  const files = d.fsApi || fs;
  const log = d.log || (() => {});
  let busy = null;
  const readState = () => { try { return JSON.parse(files.readFileSync(d.stateFile, 'utf8')); } catch { return {}; } };
  const writeState = (s) => { try { files.writeFileSync(d.stateFile, JSON.stringify(s)); } catch { /* best effort */ } };

  async function run() {
    if ((d.platform || process.platform) !== 'win32') return 'noop';
    try {
      const shown = await d.exec('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${RULE_NAME}`]);
      if (shown.code === 0) return 'present';
      const st = readState();
      if (st.version === d.version) { log(`firewall rule: already asked for ${d.version} (${st.result}), not asking again`); return 'skipped'; }
      const r = await d.exec('powershell.exe', psArgs(elevatedScript(d.execPath)));
      const result = r.code === 0 ? 'added' : 'declined';
      writeState({ version: d.version, result });
      log(result === 'added' ? 'firewall rule added' : `firewall rule not added (elevation declined or failed, code ${r.code}); Windows will ask on first use`);
      return result;
    } catch (e) {
      log(`firewall rule check failed: ${e && e.message}`);
      return 'skipped';
    }
  }
  return { ensure: () => (busy ||= run().finally(() => { busy = null; })) };
}

/** The real exec: resolves with the exit code, never rejects. */
function realExec(file, args) {
  return new Promise((resolve) => {
    require('node:child_process').execFile(file, args, { windowsHide: true, timeout: 120000 }, (err) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0 }));
  });
}

module.exports = { createWinFirewall, realExec, addRuleArgs, elevatedScript, RULE_NAME };
