// Settings section "iCloud backup": Back up now, last backup time, daily auto-backup toggle and the restore dialog.
// `api` is window.agentOffice.icloud; `modal` is the sidebar's { open(title, body, buttons), close() }.
export function icloudSection({ h, t, api, modal }) {
  const status = h('div', { class: 'sb-hint' });
  const auto = h('input', { type: 'checkbox', onchange: () => api.set({ auto: auto.checked }) });
  const errText = (r) => (r.code === 'icloud-off' ? t('icloud.off') : r.error || t('icloud.failed'));
  const when = (at) => (at ? new Date(at).toLocaleString() : t('icloud.never'));
  api.onProgress?.((ev) => { status.textContent = ev.phase === 'downloading' ? t('icloud.downloading') : t('icloud.progress', { i: ev.i, n: ev.n, name: ev.name }); });
  const refresh = () => api.status().then((s) => {
    if (!s?.ok) return;
    auto.checked = s.auto;
    status.textContent = t('icloud.last', { time: when(s.last) });
  }).catch(() => {});
  const backupBtn = h('button', { class: 'sb-btn', onclick: async () => {
    backupBtn.disabled = true; status.textContent = t('icloud.working');
    try { const r = await api.backup(); if (r.ok) { await refresh(); if (r.problems?.length) status.textContent += ` (${t('icloud.problems', { n: r.problems.length })})`; } else status.textContent = errText(r); } finally { backupBtn.disabled = false; }
  } }, t('icloud.backupNow'));
  const restoreBtn = h('button', { class: 'sb-btn', onclick: async () => {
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
      go.disabled = true;
      const r = await api.restore(machine, chosen.filter((x) => x.machine === machine).map((x) => x.id));
      go.disabled = false;
      if (!r.ok) { if (r.code !== 'cancelled') out.textContent = errText(r); return; }
      out.textContent = r.results.map((x) => `${x.name}: ${t(`icloud.s_${x.status}`)}${x.error ? ` (${x.error})` : ''}`).join('\n');
      out.style.whiteSpace = 'pre-line';
    } }, t('icloud.restoreSelected'));
    modal.open(t('icloud.restoreTitle'), [...body, out], [go, h('button', { class: 'sb-btn', onclick: () => modal.close() }, t('sidebar.close'))]);
  }

  refresh();
  return h('div', { class: 'sb-botcolor', 'data-settings-section': 'icloud' },
    h('div', {}, h('b', {}, t('icloud.title'))),
    h('div', {}, backupBtn, ' ', restoreBtn),
    status,
    h('label', { class: 'sb-check' }, auto, ' ', t('icloud.auto')),
    h('div', { class: 'sb-hint' }, t('icloud.signIn')));
}
