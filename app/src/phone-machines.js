'use strict';
// The linked machines a phone sees (cap 'machines'): pure cleaning of the rows and the phone's task to a remote project.
// Bundled into the iOS worklet through link-wire.js, so it requires nothing.

const MAX_MACHINES = 8;
const MAX_PROJECTS = 60;
const ROWS_BYTES = 48000;   // a link frame holds 64 KB
const MAX_TASK = 8000;
const text = (v, max = 80) => (typeof v === 'string' ? v.slice(0, max) : '');
const isMachineId = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

const cleanProject = (p) => (p && text(p.id, 64) && text(p.name)
  ? { id: text(p.id, 64), name: text(p.name), engine: text(p.engine, 20), state: text(p.state, 20), status: text(p.status, 20) } : null);

/** Whitelisted rows that fit one frame: what does not fit is dropped from the tail, flagged `truncated`. */
function cleanMachines(list) {
  let size = 0;
  return (Array.isArray(list) ? list : []).filter((m) => m && isMachineId(m.id)).slice(0, MAX_MACHINES).map((m) => {
    const row = { id: m.id, name: text(m.name || m.machine), online: m.online === true, lastSeen: Number(m.lastSeen) || 0, projects: [] };
    size += JSON.stringify(row).length * 2;
    const all = (Array.isArray(m.projects) ? m.projects : []).map(cleanProject).filter(Boolean);
    for (const p of all.slice(0, MAX_PROJECTS)) {
      const n = new TextEncoder().encode(JSON.stringify(p)).length + 1;
      if (size + n > ROWS_BYTES) break;
      size += n;
      row.projects.push(p);
    }
    return row.projects.length < all.length || m.truncated === true ? { ...row, truncated: true } : row;
  });
}

/**
 * A phone's task for a project of a linked machine, over the desktop's own dispatch (the other machine applies its approval
 * rules). Nothing is held for an offline machine.
 * deps: { link, redact, dispatchRemote, record }
 * @returns {{ status: string, reason?: string }}
 */
function sendToMachine(deps, { machine, project, text: task }) {
  const l = deps.link();
  if (!l || !l.devices.some((d) => d.pub === machine && d.kind !== 'controller')) return { status: 'rejected', reason: 'unknown-machine' };
  if (!l.conns.has(machine)) return { status: 'rejected', reason: 'offline' };
  const p = (l.remotes.get(machine)?.snap?.projects || []).find((x) => x.id === project);
  if (!p) return { status: 'rejected', reason: 'unknown-project' };
  const clean = deps.redact(String(task || '')).trim();
  if (!clean) return { status: 'rejected', reason: 'empty' };
  if (clean.length > MAX_TASK) return { status: 'rejected', reason: 'too-large' };
  const r = deps.dispatchRemote(machine, p.id, clean, { projectName: p.name });
  if (r.status !== 'rejected') deps.record(r, machine, p);
  return { status: r.status, ...(r.reason ? { reason: r.reason } : {}) };
}

module.exports = { MAX_MACHINES, MAX_PROJECTS, MAX_TASK, isMachineId, cleanMachines, sendToMachine };
