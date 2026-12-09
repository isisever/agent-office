// Project handoff progress (src/sync-jobs.js): a small top-bar chip while a transfer runs, a popover listing the jobs
// (bar, bytes, files, current file, speed, ETA, Cancel) and toasts on start, done and failure.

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

/** Chip text for the running jobs: "⇄ myproj 42%" or "⇄ 120 MB" when the total is unknown. @param {any[]} running */
export function chipText(running) {
  if (!running.length) return '';
  const j = running[0];
  const pct = percentOf(j);
  const more = running.length > 1 ? ` +${running.length - 1}` : '';
  return `⇄ ${pct == null ? fmtSize(j.bytesDone) : `${j.project} ${pct}%`}${more}`;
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
    const pct = percentOf(j);
    const title = document.createElement('div');
    title.className = 'sync-title';
    title.textContent = `${j.project} ⇄ ${j.machine}`;
    const bar = document.createElement('div');
    bar.className = `sync-bar${pct == null ? ' indeterminate' : ''}`;
    const fill = document.createElement('div');
    fill.style.width = `${pct == null ? 40 : pct}%`;
    bar.append(fill);
    const stat = document.createElement('div');
    stat.className = 'sync-stat';
    if (j.finishedAt) stat.textContent = j.ok ? t('sync.done') : j.unknown ? t('sync.unknown') : t('sync.failedWith', { reason: reasonText(j.error) });
    else {
      const left = j.bytesTotal != null ? fmtSize(Math.max(0, j.bytesTotal - j.bytesDone)) : '?';
      stat.textContent = t('sync.stat', { done: fmtSize(j.bytesDone), total: fmtSize(j.bytesTotal), left, files: j.filesDone ?? 0, filesTotal: j.filesTotal ?? '?' });
    }
    row.append(title, bar, stat);
    if (!j.finishedAt) {
      if (j.currentFile) { const f = document.createElement('div'); f.className = 'sync-file'; f.textContent = j.currentFile; row.append(f); }
      const sp = document.createElement('div');
      sp.className = 'sync-speed';
      sp.textContent = t('sync.speed', { speed: `${fmtSize(j.speed)}/s`, eta: fmtEta(j.eta) });
      row.append(sp);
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
    button.textContent = chipText(r);
    button.title = t('sync.chipTitle');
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
  api.sync.onChange?.(apply);
  api.sync.onFocus?.(() => { if (running().length) open(); });
  api.sync.jobs().then(apply).catch(() => {});
  return { jobFor: (deviceId, projectId) => jobs.find((j) => !j.finishedAt && j.key === `${deviceId}/${projectId}`) || null, open };
}
