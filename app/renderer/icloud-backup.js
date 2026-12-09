// Settings section "iCloud backup": Back up now, last backup time, daily auto-backup toggle and the restore dialog.
// `api` is window.agentOffice.icloud; `modal` is the sidebar's { open(title, body, buttons), close() }.
import { buildJobView, updateJobView, problemSummary } from './icloud-job-view.js';

export function icloudSection({ h, t, api, modal }) {
  const status = h('div', { class: 'sb-hint' });
  const auto = h('input', { type: 'checkbox', onchange: () => api.set({ auto: auto.checked }) });
  // icloud-off: the location panel must be reloaded so "Use a local folder" appears.
  const errText = (r) => {
    if (r.code === 'icloud-off') { refresh(); return t('icloud.off'); }
    if (r.code === 'folder-in-project') return t('icloud.folderInProject');
    return r.error || t('icloud.failed');
  };
  const when = (at) => (at ? new Date(at).toLocaleString() : t('icloud.never'));
  const where = h('div', { class: 'sb-hint ic-where' });
  const chooseBtn = h('button', { class: 'sb-btn', onclick: async () => { const r = await api.chooseFolder?.(); if (r?.ok) await refresh(); else if (r?.code === 'folder-in-project') status.textContent = t('icloud.folderInProject'); } }, t('icloud.chooseFolder'));
  const defaultBtn = h('button', { class: 'sb-btn', onclick: async () => { await api.set({ folder: '' }); await refresh(); } }, t('icloud.useDefault'));
  const localBtn = h('button', { class: 'sb-btn', onclick: async () => { const r = await api.useLocal?.(); if (r?.ok) await refresh(); } }, t('icloud.useLocal'));
  const jobBox = h('div', { class: 'ic-job' });
  /** Renders the job (live item list with sizes, status and a bar per item, plus totals) and keeps the buttons in step with it. */
  const showJob = (job) => {
    const running = !!job && job.running;
    backupBtn.disabled = running; restoreBtn.disabled = running;
    backupBtn.textContent = running ? t('icloud.runningView') : t('icloud.backupNow');
    status.hidden = running;   // the job summary below says the same thing in more detail
    if (!job) { jobBox.replaceChildren(); view = null; return; }
    if (!view) view = buildJobView(h);
    updateJobView(view, job, { h, t });
    if (view.root.parentNode !== jobBox) jobBox.replaceChildren(view.root);
  };
  /** @type {ReturnType<typeof buildJobView> | null} */
  let view = null;
  api.job?.().then((r) => showJob(r?.job || null)).catch(() => {});
  api.onJob?.(showJob);
  api.onProgress?.((ev) => { if (!status.isConnected) return; status.textContent = ev.phase === 'downloading' ? t('icloud.downloading') : t('icloud.progress', { i: ev.i, n: ev.n, name: ev.name }); });
  const refresh = () => api.status().then((s) => {
    if (!s?.ok) return;
    auto.checked = s.auto;
    status.textContent = t('icloud.last', { time: when(s.last) });
    where.textContent = s.location?.root ? t('icloud.backingUpTo', { path: s.location.root }) : (s.location?.code === 'icloud-off' ? t('icloud.off') : (s.location?.error || ''));
    defaultBtn.hidden = !s.folder;
    localBtn.hidden = s.location?.kind !== 'unavailable';
  }).catch(() => {});
  const backupBtn = h('button', { class: 'sb-btn', onclick: async () => {
    backupBtn.disabled = true; status.textContent = t('icloud.working');
    try { const r = await api.backup(); if (r.running) { showJob(r.job); return; } if (r.ok) { await refresh(); if (r.problems?.length) status.textContent += ` (${problemSummary({ items: r.problems.map((x) => ({ name: x.name, status: 'failed', error: x.error })) }, t)})`; } else status.textContent = errText(r); } finally { if (api.job) api.job().then((x) => showJob(x?.job || null)).catch(() => { backupBtn.disabled = false; }); else backupBtn.disabled = false; }
  } }, t('icloud.backupNow'));
  const restoreBtn = h('button', { class: 'sb-btn', onclick: async () => {
    const cur = await api.job?.().catch(() => null);
    if (cur?.job?.running) { showJob(cur.job); return; }
    const r = await api.list();
    if (!r.ok) { status.textContent = errText(r); return; }
    openRestore(r.backups);
  } }, t('icloud.restore'));

  function openRestore(backups) {
    if (!backups.length) { status.textContent = t('icloud.noBackups'); return; }
    const out = h('div', { class: 'sb-hint' });
    const picks = [];
    const body = backups.map((b) => h('div', {},
      h('div', { class: 'sb-hint' }, `${b.machine} — ${when(b.at)}`),
      b.notDownloaded ? h('div', { class: 'sb-hint' }, t('icloud.notDownloaded')) : null,
      ...b.projects.map((p) => {
        const box = h('input', { type: 'checkbox', disabled: !p.complete && !p.remote });
        picks.push({ machine: b.machine, id: p.id, box });
        return h('label', { class: 'sb-check' }, box, ' ', p.name, ' ', h('span', { class: 'sb-hint' }, !p.complete && !p.remote ? t('icloud.s_incomplete') : p.hasFiles || p.remote ? '' : t('icloud.manual')));
      })));
    const go = h('button', { class: 'sb-btn primary', onclick: async () => {
      const chosen = picks.filter((x) => x.box.checked);
      const machine = chosen[0]?.machine;
      if (!machine) return;
      if (go.disabled) return;
      go.disabled = true;   // a second click must not start a second restore
      let r;
      try { r = await api.restore(machine, chosen.filter((x) => x.machine === machine).map((x) => x.id)); } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
      if (r.running) { modal.close(); showJob(r.job); return; }
      go.disabled = false;
      if (!r.ok) { if (r.code !== 'cancelled') out.textContent = errText(r); return; }
      const sm = r.summary;
      const head = sm ? [t('icloud.sumRestore', { done: sm.restored + sm.exists, total: sm.expected }), ...(sm.waiting ? [t('icloud.sumStillDownloading', { waiting: sm.waiting })] : []), ...(sm.failed ? [t('icloud.sumFailed', { failed: sm.failed })] : [])].join(', ') + (sm.waiting ? `\n${t('icloud.retryHint')}\n` : '\n') : '';
      out.textContent = head + r.results.map((x) => `${x.name}: ${t(`icloud.s_${x.status}`)}${x.error ? ` (${x.error})` : ''}`).join('\n');
      out.style.whiteSpace = 'pre-line';
    } }, t('icloud.restoreSelected'));
    modal.open(t('icloud.restoreTitle'), [...body, out], [go, h('button', { class: 'sb-btn', onclick: () => modal.close() }, t('sidebar.close'))]);
  }

  refresh();
  return h('div', { class: 'ic-section', 'data-settings-section': 'icloud' },
    h('div', { class: 'ic-actions' }, backupBtn, restoreBtn, status),
    where,
    h('div', { class: 'ic-actions' }, chooseBtn, localBtn, defaultBtn),
    jobBox,
    h('label', { class: 'sb-check ic-auto' }, auto, h('span', {}, t('icloud.auto'))),
    h('div', { class: 'sb-hint' }, t('icloud.signIn')));
}
