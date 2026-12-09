// Settings section "iCloud backup": Back up now, last backup time, daily auto-backup toggle and the restore dialog.
// `api` is window.agentOffice.icloud; `modal` is the sidebar's { open(title, body, buttons), close() }.
import { fmtBytes, itemPct, itemStatusText, summaryText } from './icloud-job-view.js';

export function icloudSection({ h, t, api, modal }) {
  const status = h('div', { class: 'sb-hint' });
  const auto = h('input', { type: 'checkbox', onchange: () => api.set({ auto: auto.checked }) });
  const errText = (r) => (r.code === 'icloud-off' ? t('icloud.off') : r.error || t('icloud.failed'));
  const when = (at) => (at ? new Date(at).toLocaleString() : t('icloud.never'));
  const jobBox = h('div', { class: 'ic-job' });
  /** Renders the job (live item list with sizes, status and a bar per item, plus totals) and keeps the buttons in step with it. */
  const showJob = (job) => {
    const running = !!job && job.running;
    backupBtn.disabled = running; restoreBtn.disabled = running;
    backupBtn.textContent = running ? t('icloud.runningView') : t('icloud.backupNow');
    jobBox.replaceChildren();
    status.hidden = running;   // the job summary below says the same thing in more detail
    if (!job) return;
    const total = job.bytesTotal || 0;
    const overall = total ? Math.min(100, Math.round(((job.bytesDone || 0) / total) * 100)) : null;
    jobBox.append(h('div', { class: 'ic-sum' }, `${job.kind === 'restore' ? t('icloud.kindRestore') : t('icloud.kindBackup')}: ${summaryText(job, t)}`),
      h('div', { class: `ic-bar ic-total${overall === null ? ' ic-unknown' : ''}` }, h('div', { class: 'ic-fill', style: `width:${overall ?? 100}%` })));
    if (job.error) jobBox.append(h('div', { class: 'sb-hint' }, job.error));
    const list = h('div', { class: 'ic-list' });
    jobBox.append(list);
    for (const it of job.items) {
      const pct = itemPct(it);
      const bar = h('div', { class: `ic-bar${pct === null ? ' ic-unknown' : ''}` }, h('div', { class: 'ic-fill', style: `width:${pct ?? 100}%` }));
      list.append(h('div', { class: `ic-item ic-${it.status}`, title: it.error || it.detail || '' }, h('span', { class: 'ic-name' }, it.name), h('span', { class: 'sb-hint ic-meta' }, `${fmtBytes(it.bytes)} · ${itemStatusText(it, t)}${it.error ? ` (${it.error === 'folder missing' ? t('icloud.folderMissingHint') : it.error})` : ''}`), bar));
    }
  };
  api.job?.().then((r) => showJob(r?.job || null)).catch(() => {});
  api.onJob?.(showJob);
  api.onProgress?.((ev) => { if (!status.isConnected) return; status.textContent = ev.phase === 'downloading' ? t('icloud.downloading') : t('icloud.progress', { i: ev.i, n: ev.n, name: ev.name }); });
  const refresh = () => api.status().then((s) => {
    if (!s?.ok) return;
    auto.checked = s.auto;
    status.textContent = t('icloud.last', { time: when(s.last) });
  }).catch(() => {});
  const backupBtn = h('button', { class: 'sb-btn', onclick: async () => {
    backupBtn.disabled = true; status.textContent = t('icloud.working');
    try { const r = await api.backup(); if (r.running) { showJob(r.job); return; } if (r.ok) { await refresh(); if (r.problems?.length) status.textContent += ` (${t('icloud.problems', { n: r.problems.length })})`; } else status.textContent = errText(r); } finally { if (api.job) api.job().then((x) => showJob(x?.job || null)).catch(() => { backupBtn.disabled = false; }); else backupBtn.disabled = false; }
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
    h('div', { class: 'ic-title' }, h('b', {}, t('icloud.title'))),
    h('div', { class: 'ic-actions' }, backupBtn, restoreBtn, status),
    jobBox,
    h('label', { class: 'sb-check' }, auto, ' ', t('icloud.auto')),
    h('div', { class: 'sb-hint' }, t('icloud.signIn')));
}
