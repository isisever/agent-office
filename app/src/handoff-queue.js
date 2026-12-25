// Handoffs waiting for the project's session to end. Persisted (ids and a flag only, no secrets) so that a restart
// does not lose them. A handoff fires once the project was idle on two checks in a row and its device is online.
const fs = require('fs');
const path = require('path');

const IDLE_CHECKS = 2;

/**
 * @param {{ file: string, exists: (projectId: string) => boolean, busy: (projectId: string) => boolean,
 *   online: (deviceId: string) => boolean, run: (item: any) => void, gone: (item: any) => void, changed?: () => void }} d
 */
function createQueue(d) {
  let items = [];
  try { items = JSON.parse(fs.readFileSync(d.file, 'utf8')).filter((x) => x && typeof x.projectId === 'string' && typeof x.deviceId === 'string'); } catch { /* none */ }
  const idle = new Map();
  const save = () => {
    try { fs.mkdirSync(path.dirname(d.file), { recursive: true }); fs.writeFileSync(d.file, JSON.stringify(items)); } catch (e) { console.error('handoff queue:', e.message); }
    d.changed?.();
  };
  const remove = (projectId) => {
    const found = items.find((x) => x.projectId === projectId);
    if (!found) return false;
    items = items.filter((x) => x !== found);
    idle.delete(projectId);
    save();
    return true;
  };
  return {
    list: () => items.map((x) => ({ ...x })),
    add(item) { items = [...items.filter((x) => x.projectId !== item.projectId), item]; idle.delete(item.projectId); save(); },
    cancel: remove,
    tick() {
      for (const item of [...items]) {
        if (!d.exists(item.projectId)) { remove(item.projectId); d.gone(item); continue; }
        if (d.busy(item.projectId) || !d.online(item.deviceId)) { idle.delete(item.projectId); continue; }
        const n = (idle.get(item.projectId) || 0) + 1;
        idle.set(item.projectId, n);
        if (n >= IDLE_CHECKS) { remove(item.projectId); d.run(item); }
      }
    },
  };
}

module.exports = { createQueue, IDLE_CHECKS };
