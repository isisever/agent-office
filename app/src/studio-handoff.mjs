// Studio: project handoff ("Hand off to <device>") model. Pure helpers over the link view (api.link.get()): the Studio
// project menu, the incoming-offer banner and the "handed off" badge all read these. The actions themselves are the
// Office's own IPC (link:handOff, link:handoffAnswer, link:handoffAsk, link:handoffKeep); nothing here talks to main.

const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');

/**
 * What the project menu offers for a project.
 * - `unknown`: a handoff whose outcome is unknown (the project is locked): ask the receiver again or keep it here.
 * - `devices`: paired devices (offline ones disabled); only Claude Code projects can be handed off.
 * - `null`: nothing to show (no paired device).
 * @param {{ dir?: string, engine?: string } | null | undefined} project
 * @param {{ devices?: any[], owners?: any[] } | null | undefined} link
 */
export function handoffMenuModel(project, link) {
  if (!project) return null;
  const owner = ownerOf(project, link);
  if (owner?.unknown) return { kind: 'unknown', device: owner.deviceName, dir: owner.dir, online: owner.online };
  const devices = (Array.isArray(link?.devices) ? link.devices : []).filter((d) => d && typeof d.id === 'string' && typeof d.name === 'string');
  if (!devices.length) return null;
  return { kind: 'devices', claude: project.engine === 'claude', devices: devices.map((d) => ({ id: d.id, name: d.name, online: Boolean(d.online) })) };
}

/** The `owners` entry for a project folder (a project handed off from here, or a handoff of unknown outcome). */
export function ownerOf(/** @type {{ dir?: string } | null | undefined} */ project, /** @type {{ owners?: any[] } | null | undefined} */ link) {
  const dir = str(project?.dir);
  if (!dir) return null;
  const hit = (Array.isArray(link?.owners) ? link.owners : []).find((o) => o && str(o.dir) === dir);
  return hit ? { dir, deviceName: str(hit.deviceName) || '?', unknown: Boolean(hit.unknown), online: Boolean(hit.online) } : null;
}

/** Offers and transfers for the sidebar banner: incoming first (they wait for an answer), then outgoing transfers. */
export function handoffBanner(/** @type {{ handoffs?: { in?: any[], out?: any[] } } | null | undefined} */ link) {
  const ho = link?.handoffs || {};
  return { incoming: Array.isArray(ho.in) ? ho.in.filter((x) => x && str(x.id)) : [], outgoing: Array.isArray(ho.out) ? ho.out.filter((x) => x && str(x.id)) : [] };
}

/** True when the banner has something to show. */
export function bannerVisible(/** @type {ReturnType<typeof handoffBanner>} */ b) {
  return b.incoming.length + b.outgoing.length > 0;
}

/** Percent 0-100 of a transfer. */
export function percent(/** @type {number} */ done, /** @type {number} */ total) {
  return total ? Math.min(100, Math.floor((done / total) * 100)) : 0;
}
