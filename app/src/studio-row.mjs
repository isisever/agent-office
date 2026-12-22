// Studio project row + chat header: pure helpers shared with the Office sidebar's rules.
import { cap } from './engine-caps.mjs';
import { ownerOf } from './studio-handoff.mjs';

/** The engine a project row runs on (same rule as the Office sidebar's engineOfRow). */
export function rowEngine(/** @type {{ engine?: string } | null | undefined} */ p) {
  const e = p?.engine;
  return e === 'agy' || e === 'commandcode' || e === 'opencode' ? e : 'claude';
}

/** Locale key of the engine label the Office project card shows. */
export function engineLabelKey(/** @type {{ engine?: string } | null | undefined} */ p) {
  const e = rowEngine(p);
  return e === 'claude' ? 'sidebar.engineClaude' : e === 'opencode' ? 'sidebar.ocHint' : e === 'commandcode' ? 'sidebar.cmdHint' : 'sidebar.agyHint';
}

/** Whether the row shows the cost chip: the engine reports cost and a usage brief exists for the project. */
export function costChipVisible(/** @type {{ engine?: string, id?: string } | null | undefined} */ p, /** @type {{ has: (id: string) => boolean }} */ briefs) {
  return Boolean(p?.id) && cap(rowEngine(p), 'cost').ok && briefs.has(/** @type {string} */ (p?.id));
}

/** The locked state of a project's chat: handed off (or outcome unknown) to another device → input paused. */
export function chatLock(/** @type {{ dir?: string } | null | undefined} */ project, /** @type {{ owners?: any[] } | null | undefined} */ link) {
  const o = ownerOf(project, link);
  return o ? { device: o.deviceName, unknown: o.unknown } : null;
}
