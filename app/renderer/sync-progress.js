// Project handoff progress (src/sync-jobs.js): a small top-bar chip while a transfer runs, a popover listing the jobs
// (phase in words, elapsed time, bar, bytes, files, speed, ETA, Cancel) and toasts on start, done and failure.
import { phaseOf } from '../src/sync-phase.mjs';

/** 1536 → "1.5 KB"; null when the number is unknown. @param {number | null | undefined} n */
export function fmtSize(n) {
  if (n == null || !Number.isFinite(n)) return '?';
  const u = ['B', 'KB', 'MB', 'GB'];
  let v = Math.max(0, n);
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

/** 95 → "1:35"; 3700 → "1:01:40"; null stays "?". @param {number | null | undefined} s */
export function fmtEta(s) {
  if (s == null || !Number.isFinite(s)) return '?';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

/** Percent done, or null when the total is unknown. @param {any} j */
export function percentOf(j) {
  return j.bytesTotal > 0 ? Math.min(100, Math.floor((j.bytesDone / j.bytesTotal) * 100)) : null;
}

/**
 * Chip text for the first running job: "⇄ myproj · waiting for accept", plus "+N" for the others.
 * @param {any[]} running @param {(key: string, vars?: Record<string, any>) => string} t
 */
export function chipText(running, t) {
  if (!running.length) return '';
  const v = phaseOf(running[0], Date.now());
  const more = running.length > 1 ? ` +${running.length - 1}` : '';
  return `⇄ ${running[0].project} · ${t(`sync.short.${v.phase}`, v.vars)}${more}`;
}

/**
 * @param {{ button: HTMLElement | null, api: any, t: (key: string, vars?: Record<string, any>) => string, onChange?: () => void }} o
 * @returns {{ jobFor: (deviceId: string, projectId: string) => any, open: () => void } | null}
 */
export function mountSyncProgress({ button, api, t, onChange = () => {} }) {
  if (!button || !api?.sync) return null;
  /** @type {any[]} */ let jobs = [];
  const seen = new Map();   // job id → last finishedAt we toasted for
  let first = true;
  const pop = document.createElement('div');
  pop.className = 'sync-pop';
  pop.setAttribute('role', 'dialog');
  pop.hidden = true;
  document.body.append(pop);
  const running = () => jobs.filter((j) => !j.finishedAt);

  function toast(/** @type {string} */ text) {
    const note = document.createElement('div');
    note.className = 'st-ctx st-sleep-note';
    note.setAttribute('role', 'status');
    note.style.cssText = 'left:16px;bottom:16px;top:auto;padding:8px 12px';
    note.textContent = text;
    document.body.append(note);
    setTimeout(() => note.remove(), 4000);
  }
  /** A reason code as readable text: the main.handoffReason string when there is one, else the code itself. */
  function reasonText(/** @type {string} */ code) {
    const key = `main.handoffReason.${code}`;
    const v = t(key);
    return v && v !== key ? v : String(code || '');
  }
  function jobRow(/** @type {any} */ j) {
    const row = document.createElement('div');
    row.className = 'sync-job';
    const view = phaseOf(j, Date.now());
    const sending = view.phase === 'code' || view.phase === 'sessions';
    const pct = sending || j.finishedAt ? percentOf(j) : null;   // no "0%" while nothing is on the wire
    const title = document.createElement('div');
    title.className = 'sync-title';
    title.textContent = `${j.project} ⇄ ${j.machine}`;
    const bar = document.createElement('div');
    bar.className = `sync-bar${pct == null ? ' indeterminate' : ''}`;
    const fill = document.createElement('div');
    fill.style.width = `${pct == null ? 40 : pct}%`;
    bar.append(fill);
    const line = (/** @type {string} */ cls, /** @type {string} */ text) => {
      const el = document.createElement('div');
      el.className = cls;
      el.textContent = text;
      return el;
    };
    const vars = j.finishedAt && !j.ok ? { ...view.vars, reason: reasonText(j.error) } : view.vars;
    const label = !j.finishedAt ? t(`sync.phase.${view.phase}`, vars) : j.ok ? t('sync.done') : j.unknown ? t('sync.unknown') : t('sync.failedWith', vars);
    row.append(title, line('sync-phase', `${label} · ${view.elapsed}`));
    if (view.accept) row.append(line('sync-hint', t('sync.acceptHint', vars)));
    row.append(bar);
    if (!j.finishedAt) {
      if (sending) {
        const left = j.bytesTotal != null ? fmtSize(Math.max(0, j.bytesTotal - j.bytesDone)) : '?';
        row.append(
          line('sync-stat', t('sync.stat', { done: fmtSize(j.bytesDone), total: fmtSize(j.bytesTotal), left, files: j.filesDone ?? 0, filesTotal: j.filesTotal ?? '?' })),
          line('sync-speed', t('sync.speed', { speed: `${fmtSize(j.speed)}/s`, eta: fmtEta(j.eta) })),
        );
      }
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'sb-x';
      c.textContent = t('sync.cancel');
      c.disabled = !j.cancellable;
      c.onclick = () => { c.disabled = true; api.sync.cancel(j.id); };
      row.append(c);
    }
    return row;
  }
  function render() {
    const r = running();
    button.hidden = !r.length;
    button.textContent = chipText(r, t);
    button.title = r.map((j) => {
      const v = phaseOf(j, Date.now());
      return [`${j.project}: ${t(`sync.phase.${v.phase}`, v.vars)} · ${v.elapsed}`, v.accept ? t('sync.acceptHint', v.vars) : ''].filter(Boolean).join('\n');
    }).join('\n') || t('sync.chipTitle');
    if (!r.length && !pop.hidden && !jobs.length) pop.hidden = true;
    if (!pop.hidden) pop.replaceChildren(...jobs.slice().reverse().map(jobRow));
  }
  function open() {
    pop.hidden = false;
    const b = button.getBoundingClientRect();
    pop.style.top = `${Math.round(b.bottom + 4)}px`;
    pop.style.right = `${Math.max(8, Math.round(window.innerWidth - b.right))}px`;
    render();
  }
  function announce() {
    for (const j of jobs) {
      const last = seen.get(j.id);
      seen.set(j.id, j.finishedAt || 0);
      if (first) continue;   // jobs that already existed when the window opened are not announced
      if (last === undefined && !j.finishedAt) toast(t('sync.started', { project: j.project, machine: j.machine }));
      else if (j.finishedAt && !last) {
        if (j.ok) toast(t('sync.doneToast', { project: j.project, machine: j.machine }));
        else if (j.unknown) toast(t('sync.unknownToast', { project: j.project, machine: j.machine }));
        else if (j.error === 'cancelled-by-user') toast(t('sync.cancelledToast', { project: j.project }));
        else toast(t('sync.failedToast', { project: j.project, machine: j.machine, reason: reasonText(j.error) }));
      }
    }
  }
  function apply(/** @type {any[]} */ list) { jobs = Array.isArray(list) ? list : []; announce(); first = false; render(); onChange(); }
  button.addEventListener('click', () => { if (pop.hidden) open(); else pop.hidden = true; });
  document.addEventListener('mousedown', (e) => { if (!pop.hidden && !pop.contains(/** @type {Node} */ (e.target)) && e.target !== button) pop.hidden = true; });
  setInterval(() => { if (running().length) render(); }, 1000);   // elapsed time moves even when main has nothing new
  api.sync.onChange?.(apply);
  api.sync.onFocus?.(() => { if (running().length) open(); });
  api.sync.jobs().then(apply).catch(() => {});
  return { jobFor: (deviceId, projectId) => jobs.find((j) => !j.finishedAt && j.key === `${deviceId}/${projectId}`) || null, open };
}
