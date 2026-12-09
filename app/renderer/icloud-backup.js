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
    if (r.code === 'restore-watching') return t('icloud.restoreWatching');
    return r.error || t('icloud.failed');
  };
  const when = (at) => (at ? new Date(at).toLocaleString() : t('icloud.never'));
  const where = h('div', { class: 'sb-hint ic-where' });
  const chooseBtn = h('button', { class: 'sb-btn', onclick: async () => { const r = await api.chooseFolder?.(); if (r?.ok) await refresh(); else if (r?.code === 'folder-in-project') status.textContent = t('icloud.folderInProject'); } }, t('icloud.chooseFolder'));
  const defaultBtn = h('button', { class: 'sb-btn', onclick: async () => { await api.set({ folder: '' }); await refresh(); } }, t('icloud.useDefault'));
  const localBtn = h('button', { class: 'sb-btn', onclick: async () => { const r = await api.useLocal?.(); if (r?.ok) await refresh(); } }, t('icloud.useLocal'));
  const gdBox = h('div', { class: 'ic-actions ic-gdrive' });
  const gdNote = h('div', { class: 'sb-hint ic-gd-note' });
  /** Google Drive options: one button per detected account, or the install hint. Detection is async and never blocks the section. */
  const refreshGdrive = () => (api.gdrive ? api.gdrive() : Promise.resolve(null)).then((g) => {
    if (!g?.ok) return;
    const btns = g.installed
      ? g.options.map((o) => h('button', { class: 'sb-btn', onclick: async () => { try { const r = await api.useGdrive(o.folder); if (r?.ok) await refresh(); else status.textContent = r?.code === 'folder-in-project' ? t('icloud.folderInProject') : (r?.error || t('icloud.failed')); } catch (err) { status.textContent = String((err && err.message) || err); await refresh(); } } }, o.account ? t('icloud.useGdriveAccount', { account: o.account }) : t('icloud.useGdrive')))
      : [h('span', { class: 'sb-hint' }, t('icloud.gdriveInstall')), h('a', { href: g.downloadUrl, class: 'sb-link', onclick: (ev) => { ev.preventDefault(); api.openGdriveDownload?.(); } }, g.downloadUrl)];
    gdBox.replaceChildren(...btns);
    gdNote.textContent = g.provider === 'gdrive' ? t('icloud.gdriveSyncing') : '';
  }).catch(() => {});
  const jobBox = h('div', { class: 'ic-job' });
  const watchNote = h('div', { class: 'sb-hint ic-watch', hidden: true });
  // Stops waiting for iCloud downloads of a running restore (finished items stay restored); never blocks the UI
  const cancelBtn = h('button', { class: 'sb-btn', hidden: true, onclick: () => { cancelBtn.disabled = true; api.cancel?.(); } }, t('sidebar.cancel'));
  /** Renders the job (live item list with sizes, status and a bar per item, plus totals) and keeps the buttons in step with it. */
  let lastWatching = null;
  const showJob = (job) => {
    const watching = job && 'watching' in job ? (job.watching || null) : lastWatching;   // a restore waits for iCloud files between passes
    lastWatching = watching;
    if (job && !job.items) job = null;   // a watch-only update carries no job
    const running = !!job && job.running;
    backupBtn.disabled = running; restoreBtn.disabled = running || !!watching;
    watchNote.hidden = !watching; watchNote.textContent = watching ? t('icloud.watchingWait', { n: watching.count }) : '';
    backupBtn.textContent = running ? t('icloud.runningView') : t('icloud.backupNow');
    cancelBtn.hidden = !((running && job.kind === 'restore') || watching); cancelBtn.disabled = false;
    status.hidden = running;   // the job summary below says the same thing in more detail
    if (!job) { jobBox.replaceChildren(); view = null; return; }
    if (!view) view = buildJobView(h);
    updateJobView(view, job, { h, t });
    if (view.root.parentNode !== jobBox) jobBox.replaceChildren(view.root);
  };
  /** @type {ReturnType<typeof buildJobView> | null} */
  let view = null;
  api.job?.().then((r) => showJob(r?.job ? { ...r.job, watching: r.watching || null } : (r?.watching ? { watching: r.watching } : null))).catch(() => {});
  api.onJob?.(showJob);
  api.onRestoreDone?.((r) => { if (!status.isConnected) return; if (r?.ok) { const sm = r.summary; status.textContent = (sm ? t('icloud.sumRestore', { done: sm.restored + sm.exists, total: sm.expected }) : '') + (r.notUploaded && r.notUploaded.length ? ` ${t('icloud.notUploadedSource')}` : ''); } else if (r && r.code !== 'cancelled') status.textContent = errText(r); });
  api.onProgress?.((ev) => { if (!status.isConnected) return; status.textContent = ev.phase === 'downloading' ? t('icloud.downloading') : t('icloud.progress', { i: ev.i, n: ev.n, name: ev.name }); });
  const refresh = () => api.status().then((s) => {
    if (!s?.ok) return;
    auto.checked = s.auto;
    status.textContent = t('icloud.last', { time: when(s.last) });
    where.textContent = s.location?.root ? t('icloud.backingUpTo', { path: s.location.root }) : (s.location?.code === 'icloud-off' ? t('icloud.off') : (s.location?.error || ''));
    defaultBtn.hidden = !s.folder;
    localBtn.hidden = s.location?.kind !== 'unavailable';
    refreshGdrive();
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
    const out = h('div', { class: 'sb-hint ic-rs-out' });
    const rows = [];   // { machine, id, box }
    const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 0 ? `${Math.max(1, Math.round(n / 1e6))} MB` : '');
    const go = h('button', { class: 'sb-btn primary ic-rs-go', onclick: onGo }, '');
    const toggle = h('button', { class: 'sb-btn ic-rs-toggle', onclick: () => { const all = rows.every((r) => r.box.checked || r.box.disabled); rows.forEach((r) => { if (!r.box.disabled) r.box.checked = !all; }); sync(); } }, '');
    const hint = h('span', { class: 'sb-hint' });
    const sync = () => {
      const n = rows.filter((r) => r.box.checked).length;
      const selectable = rows.filter((r) => !r.box.disabled);
      toggle.textContent = selectable.length && selectable.every((r) => r.box.checked) ? t('icloud.selectNone') : t('icloud.selectAll');
      hint.textContent = t('icloud.pickHint', { n, total: rows.length });
      go.textContent = n === 0 ? t('icloud.restoreNone') : n === 1 ? t('icloud.restoreCountOne') : t('icloud.restoreCount', { n });
      go.disabled = n === 0 || busy;
    };
    let busy = false;
    // One machine at a time: the restore runs against a single machine's backup, so the list, the count and the button always agree.
    const ordered = backups.slice().sort((x, y) => (y.at || 0) - (x.at || 0));
    let current = (ordered.find((b) => !b.self) || ordered[0]).machine;
    const listBox = h('div', { class: 'ic-rs-body' });
    const picker = h('select', { class: 'ic-rs-machine-pick', onchange: () => { current = picker.value; drawMachine(); } },
      ...ordered.map((b) => h('option', { value: b.machine }, `${b.machine} — ${when(b.at)}`)));
    picker.value = current;   // the selector must name the machine whose list is shown
    function drawMachine() {
      rows.length = 0;
      const b = ordered.find((x) => x.machine === current) || ordered[0];
      listBox.replaceChildren(h('div', { class: 'ic-rs-machine' },
        h('div', { class: 'ic-rs-head' }, `${b.machine} — ${when(b.at)}`),
        b.upload && !b.upload.complete ? h('div', { class: 'ic-rs-banner' }, t('icloud.srcUploadingBanner', { done: b.upload.uploaded, total: b.upload.total })) : null,
        b.notDownloaded ? h('div', { class: 'sb-hint' }, t('icloud.notDownloaded')) : null,
        h('div', { class: 'ic-rs-list' }, ...b.projects.map((p) => {
          const incomplete = !p.complete && !p.remote;
          const why = incomplete ? t('icloud.whyIncomplete') : p.source === 'not-uploaded' ? t('icloud.srcNotUploaded') : p.hasFiles || p.remote ? '' : t('icloud.manual');
          const box = h('input', { type: 'checkbox', disabled: incomplete });
          box.checked = !incomplete;   // everything of this machine is preselected; a row that cannot be restored explains why
          box.addEventListener('change', sync);
          rows.push({ machine: b.machine, id: p.id, box });
          return h('label', { class: `ic-rs-row${incomplete ? ' is-off' : ''}` }, box,
            h('span', { class: 'ic-rs-name', title: p.name }, p.name),
            h('span', { class: 'ic-rs-size' }, fmtSize(p.size || 0)),
            h('span', { class: `ic-rs-status${why ? ' is-warn' : ''}` }, why || t('icloud.srcReady')));
        }))));
      sync();
    }
    async function onGo() {
      const chosen = rows.filter((x) => x.box.checked);
      const machine = current;
      if (!chosen.length) return;
      if (!machine || busy) return;
      busy = true; sync();   // a second click must not start a second restore
      let r;
      try { r = await api.restore(machine, chosen.filter((x) => x.machine === machine).map((x) => x.id)); } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
      busy = false; sync();
      if (r.running) { modal.close(); if (r.job) showJob(r.job); return; }   // the restore continues in the background; the header follows icloud:job events
      if (!r.ok) { if (r.code !== 'cancelled') out.textContent = errText(r); return; }
      const sm = r.summary;
      const head = sm ? [t('icloud.sumRestore', { done: sm.restored + sm.exists, total: sm.expected }), ...(sm.waiting ? [t('icloud.sumStillDownloading', { waiting: sm.waiting })] : []), ...(sm.failed ? [t('icloud.sumFailed', { failed: sm.failed })] : [])].join(', ') + (sm.waiting ? `\n${t('icloud.retryHint')}\n` : '\n') : '';
      out.textContent = head + r.results.map((x) => `${x.name}: ${t(`icloud.s_${x.status}`)}${x.error ? ` (${x.error})` : ''}`).join('\n');
      out.style.whiteSpace = 'pre-line';
    }
    drawMachine();
    modal.open(t('icloud.restoreTitle'), [...(ordered.length > 1 ? [picker] : []), h('div', { class: 'ic-rs-bar' }, toggle, hint), listBox, out], [go, h('button', { class: 'sb-btn', onclick: () => modal.close() }, t('sidebar.close'))]);
  }

  refresh();
  return h('div', { class: 'ic-section', 'data-settings-section': 'icloud' },
    h('div', { class: 'ic-actions' }, backupBtn, restoreBtn, cancelBtn, status),
    where,
    h('div', { class: 'ic-actions' }, chooseBtn, localBtn, defaultBtn),
    gdBox,
    gdNote,
    watchNote,
    jobBox,
    h('label', { class: 'sb-check ic-auto' }, auto, h('span', {}, t('icloud.auto'))),
    h('div', { class: 'sb-hint' }, t('icloud.signIn')));
}
