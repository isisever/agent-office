'use strict';
// Windows only: makes sure the inbound allow rule "Agent Office P2P" exists, for the P2P link (HyperDHT/UDP). The
// installer (build/installer.nsh) adds it when it runs elevated; the per-user installer usually does not, so the app
// asks once, with one UAC prompt, the first time P2P is actually used (a device is paired or a permission is turned on).
// Same rule spec as installer.nsh: inbound allow, UDP, private + domain profiles (public stays closed).
// Only a genuine UAC decline (1223) is remembered; other failures retry next launch. A declined UAC prompt is remembered across updates (not per version), so the user is asked once; an accepted add is not
// retried within the same version. The rule counts as present only when its Program matches this exe (a stale rule for an
// old install path does not help). Never throws.
const fs = require('node:fs');

const RULE_NAME = 'Agent Office P2P';

/** The netsh arguments of the add, run by PowerShell: the path is single-quoted (any ' doubled) so `$` and backticks are never expanded. @param {string} program */
function addRuleArgs(program) {
  return `advfirewall firewall add rule name="${RULE_NAME}" dir=in action=allow program='${String(program).replace(/'/g, "''")}' enable=yes profile=private,domain protocol=UDP`;
}

const UAC_DECLINED = 1223;   // ERROR_CANCELLED: what a declined UAC prompt reports

/** netsh arguments that remove every rule with our name (shared by the elevated add so duplicates never accumulate). */
const deleteRuleArgs = () => `advfirewall firewall delete rule name="${RULE_NAME}"`;

/** PowerShell script that runs delete-then-add elevated (one UAC prompt). Exits 1223 when the prompt is declined, else netsh's exit code of the add. @param {string} program */
function elevatedScript(program) {
  const inner = `netsh ${deleteRuleArgs()} | Out-Null; netsh ${addRuleArgs(program)}; exit $LASTEXITCODE`;
  const encoded = Buffer.from(inner, 'utf16le').toString('base64');
  return `try { $p = Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { exit ${UAC_DECLINED} }`;
}

/** Program paths in `netsh ... show rule name=... verbose` output (one per matching rule). Locale independent: any line whose value is an absolute drive path counts, whatever its label. @param {string} out */
function rulePrograms(out) {
  return String(out || '').split(/\r?\n/).map((l) => /^\s*[^:\s][^:]*:\s+([A-Za-z]:[\\/].*?)\s*$/.exec(l)).filter(Boolean).map((m) => m[1]);
}
const normPath = (p) => String(p).replace(/\//g, '\\').toLowerCase();
/** Plain ASCII without substitution marks: only such paths can be compared reliably (netsh prints in the OEM code page, Node decodes UTF-8). */
const reliable = (p) => /^[\x20-\x7e]*$/.test(p) && !p.includes('?');

/** @param {{ code: number, out?: string }} shown @param {string} program → true when a rule for this program exists. By name alone when the program line is missing or cannot be compared reliably (other language, code page garbling). Mismatch only when a clean path clearly differs. */
function ruleCovers(shown, program) {
  if (shown.code !== 0) return false;
  if (typeof shown.out !== 'string') return true;
  const progs = rulePrograms(shown.out);
  if (!progs.length) return true;
  if (progs.some((p) => normPath(p) === normPath(program))) return true;
  return !reliable(program) || progs.some((p) => !reliable(p));
}

/** @param {{ result?: string, version?: string }} st saved state @param {string} version → why not to ask (or '' to ask). Declined is final across versions. */
function skipReason(st, version) {
  if (st.result === 'declined') return 'declined earlier';
  if (st.version === version) return `already asked for ${version} (${st.result})`;
  return '';
}

/** @param {string} script → the -EncodedCommand argument list (no quoting problems) */
function psArgs(script) {
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

/**
 * @param {{ platform?: string, exec: (file: string, args: string[]) => Promise<{ code: number, out?: string }>, execPath: string, version: string,
 *   stateFile: string, fsApi?: any, log?: (msg: string) => void }} d  exec is injectable (tests); it must resolve, never reject
 * @returns {{ ensure: () => Promise<'noop'|'present'|'added'|'declined'|'failed'|'skipped'> }}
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
      const shown = await d.exec('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${RULE_NAME}`, 'verbose']);
      if (ruleCovers(shown, d.execPath)) return 'present';
      const st = readState();
      const why = skipReason(st, d.version);
      if (why) { log(`firewall rule: ${why}, not asking again`); return 'skipped'; }
      const r = await d.exec('powershell.exe', psArgs(elevatedScript(d.execPath)));
      if (r.code === 0) { writeState({ version: d.version, result: 'added' }); log('firewall rule added'); return 'added'; }
      if (r.code === UAC_DECLINED) { writeState({ version: d.version, result: 'declined' }); log('firewall rule not added (elevation declined); Windows will ask on first use'); return 'declined'; }
      log(`firewall rule add failed (code ${r.code}); not remembered, will retry next launch`);
      return 'failed';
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
    require('node:child_process').execFile(file, args, { windowsHide: true, timeout: 120000 }, (err, stdout) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout || '') }));
  });
}

module.exports = { createWinFirewall, realExec, rulePrograms, ruleCovers, skipReason, addRuleArgs, deleteRuleArgs, elevatedScript, UAC_DECLINED, RULE_NAME };
