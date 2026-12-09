// Pure helpers that turn the iCloud job state (main process, src/cloud-job.js) into text and numbers for the UI.

/** @param {number} n */
export function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x >= 100 ? Math.round(x) : x.toFixed(1)} ${u[i]}`;
}

/** Progress of one item as 0..100, or null when it is not known (never invented). @param {any} it */
export function itemPct(it) {
  if (it.status === 'uploaded' || it.status === 'backed-up' || it.status === 'restored' || it.status === 'skipped-unchanged') return 100;
  if (it.status === 'uploading') return typeof it.uploadedPct === 'number' && it.uploadedPct > 0 ? it.uploadedPct : null;   // 0 is never shown: iCloud gives no real progress before the first file lands
  if (it.status === 'downloading') return typeof it.downloadedPct === 'number' ? it.downloadedPct : null;
  if (it.status === 'extracting') return 100;
  return it.status === 'waiting' || it.status === 'packing' ? 0 : null;
}

/** Status text of one item. An uploading item without a readable percentage is "handed to iCloud". @param {any} it @param {(k: string, v?: any) => string} t */
export function itemStatusText(it, t) {
  if (it.status === 'uploading') return typeof it.uploadedPct === 'number' && it.uploadedPct > 0 ? t('icloud.st_uploading', { pct: it.uploadedPct }) : t('icloud.st_waitingUpload');
  if (it.status === 'downloading' && it.downloadedPct !== undefined) return t('icloud.st_downloadingPct', { pct: it.downloadedPct });
  return t(`icloud.st_${it.status}`);
}

/** "12 of 30 projects, 1.2 GB of 3.4 GB, 2.2 GB left". @param {any} job @param {(k: string, v?: any) => string} t */
export function summaryText(job, t) {
  if (!job.running && job.kind === 'restore') {
    const parts = [t('icloud.sumRestore', { done: job.done, total: job.total })];
    if (job.waiting) parts.push(t('icloud.sumStillDownloading', { waiting: job.waiting }));
    if (job.failed) parts.push(t('icloud.sumFailed', { failed: job.failed }));
    return parts.join(', ');
  }
  if (!job.running && job.kind === 'backup') {
    const parts = [t('icloud.sumBackup', { done: job.done })];
    if (job.failed) parts.push(t('icloud.sumFailed', { failed: job.failed }));
    const up = uploadText(job, t);
    if (up) parts.push(up);
    else if (job.pendingUpload || job.phase === 'uploading') parts.push(t('icloud.sumWaitingUpload'));
    return parts.join(', ');
  }
  const base = t('icloud.jobSummary', { done: job.done, total: job.total, bytesDone: fmtBytes(job.bytesDone), bytesTotal: fmtBytes(job.bytesTotal), left: fmtBytes(Math.max(0, job.bytesTotal - job.bytesDone)) });
  return job.failed ? `${base}, ${t('icloud.sumFailed', { failed: job.failed })}` : base;
}

/**
 * iCloud's upload as file counts ("iCloud syncing: 12 of 58 files uploaded, safe to quit the app"), or '' when nothing is known or all files are up.
 * @param {any} job @param {(k: string, v?: any) => string} t
 */
export function uploadText(job, t) {
  const u = job && job.upload;
  if (!u || !(u.total > 0) || u.uploaded >= u.total) return '';
  if (u.ended) return t('icloud.upEnded', { done: u.uploaded, total: u.total });
  const fmt = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round((n || 0) / 1e6))} MB`);
  const eta = u.etaMs ? t('icloud.etaLeft', { time: u.etaMs >= 5400000 ? `${Math.round(u.etaMs / 360000) / 10} h` : `${Math.max(1, Math.round(u.etaMs / 60000))} min` }) : '';
  return t('icloud.upSyncBytes', { done: u.uploaded, total: u.total, bytesDone: fmt(u.bytesUploaded), bytesTotal: fmt(u.bytesTotal), eta });
}

/** Whether the top-bar chip shows: a job runs, or iCloud is still uploading the archives of a backup. @param {any} job */
export const chipVisible = (job) => !!job && (job.running || job.phase === 'uploading');

/** "iCloud ↑ 40%" for backups, "iCloud ↓ 3/10" for restores. @param {any} job @param {(k: string, v?: any) => string} t */
export function chipText(job, t) {
  if (job.kind === 'restore') return t('icloud.chipDown', { done: job.done, total: job.total });
  if (job.upload && job.upload.total > 0 && !job.upload.ended) return t('icloud.chipUpCount', { done: job.upload.uploaded, total: job.upload.total });
  const pct = job.bytesTotal > 0 ? Math.min(100, Math.floor((job.bytesDone * 100) / job.bytesTotal)) : 0;
  return t('icloud.chipUp', { pct });
}

/** How long an upload may show no change before the UI says so. */
export const STALL_MS = 5 * 60 * 1000;

/** True when no file changed upload state for a long time (file counts, not a percentage). @param {any} job */
export const uploadStalled = (job) => !!(job && job.upload && job.upload.uploaded < job.upload.total && !job.upload.ended && (job.upload.stalledMs || 0) >= STALL_MS);

/** @param {any} it */
export const isProblem = (it) => it.status === 'failed' || it.status === 'waiting-icloud';   // a slow iCloud upload never makes an item a problem; the job-level stall hint covers it

/** Sort rank: problems first, then active work, then finished and skipped items. @param {any} it */
function rank(it) {
  if (isProblem(it)) return it.status === 'failed' ? 0 : 1;
  if (['waiting', 'packing', 'uploading', 'downloading', 'extracting'].includes(it.status)) return 2;
  return 3;
}

/** Items in display order (stable inside a rank). @param {any[]} items */
export const orderItems = (items) => items.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it) - rank(b.it) || a.i - b.i).map((x) => x.it);

/** A plain-language reason and next step for a problem item, or '' when it is not one. @param {any} it @param {(k: string, v?: any) => string} t */
export function itemAdvice(it, t, job) {
  if (it.status === 'failed') {
    const e = String(it.error || '');
    if (/folder missing|ENOENT|no such/i.test(e)) return t('icloud.adviceMissing');
    if (/ENOSPC|space|quota/i.test(e)) return t('icloud.adviceSpace');
    return t('icloud.adviceFailed', { error: e || '?' });
  }
  if (it.status === 'waiting-icloud') return job && job.icloud === false ? t('icloud.adviceMissingArchive') : t('icloud.adviceWaitingDownload');
  return '';
}

/** "1 problem: DLP (folder missing)" naming the problem items, or '' when there are none. @param {any} job @param {(k: string, v?: any) => string} t */
export function problemSummary(job, t) {
  const bad = orderItems(job.items).filter(isProblem);
  if (!bad.length) return '';
  const short = (/** @type {any} */ it) => (it.status === 'failed' ? `${it.name} (${it.error || t('icloud.st_failed')})` : `${it.name} (${itemStatusText(it, t)})`);
  const shown = bad.slice(0, 3).map(short).join('; ');
  return t('icloud.problemList', { n: bad.length, list: shown + (bad.length > 3 ? '; …' : '') });
}

/** Creates the job view skeleton once; updateJobView then changes it in place, so list scroll and the page scroll survive updates. @param {(tag: string, attrs?: any, ...kids: any[]) => HTMLElement} h */
export function buildJobView(h) {
  const sum = h('div', { class: 'ic-sum' });
  const fill = h('div', { class: 'ic-fill' });
  const bar = h('div', { class: 'ic-bar ic-total' }, fill);
  const problems = h('div', { class: 'ic-problems', hidden: true });
  const error = h('div', { class: 'sb-hint', hidden: true });
  const list = h('div', { class: 'ic-list' });
  const root = h('div', { class: 'ic-jobview' }, sum, bar, problems, error, list);
  return { root, sum, bar, fill, problems, error, list, rows: new Map() };
}

/** One item row (created once per item id). */
function buildRow(h) {
  const name = h('span', { class: 'ic-name' });
  const meta = h('span', { class: 'sb-hint ic-meta' });
  const fill = h('div', { class: 'ic-fill' });
  const bar = h('div', { class: 'ic-bar' }, fill);
  const advice = h('div', { class: 'ic-advice', hidden: true });
  const el = h('div', { class: 'ic-item' }, name, meta, bar, advice);
  return { el, name, meta, bar, fill, advice };
}

/** Applies a job snapshot to the view: rows are reused by item id and only reordered when the order really changed. @param {ReturnType<typeof buildJobView>} v @param {any} job @param {{ h: any, t: (k: string, v?: any) => string }} o */
export function updateJobView(v, job, { h, t }) {
  const total = job.bytesTotal || 0;
  const overall = total ? Math.min(100, Math.round(((job.bytesDone || 0) / total) * 100)) : null;
  v.sum.textContent = `${job.kind === 'restore' ? t('icloud.kindRestore') : t('icloud.kindBackup')}: ${summaryText(job, t)}`;
  v.bar.classList.toggle('ic-unknown', overall === null);
  v.fill.style.width = `${overall ?? 100}%`;
  const ps = [problemSummary(job, t), uploadStalled(job) ? t('icloud.adviceStalled') : ''].filter(Boolean).join(' ');
  v.problems.hidden = !ps;
  v.problems.textContent = ps;
  v.error.hidden = !job.error;
  v.error.textContent = job.error || '';
  const ordered = orderItems(job.items);
  const seen = new Set();
  for (const it of ordered) {
    seen.add(it.id);
    let r = v.rows.get(it.id);
    if (!r) { r = buildRow(h); v.rows.set(it.id, r); }
    const pct = itemPct(it);
    const advice = itemAdvice(it, t, job);
    r.el.className = `ic-item ic-${it.status}${isProblem(it) ? ' ic-problem' : ''}`;
    r.el.title = it.error || (it.detail ? t(`icloud.stDetail_${it.detail}`) : '');
    r.name.textContent = it.name;
    r.meta.textContent = `${fmtBytes(it.bytes)} · ${itemStatusText(it, t)}`;
    r.bar.className = `ic-bar${pct === null ? ' ic-unknown' : ''}`;
    r.fill.style.width = `${pct ?? 100}%`;
    r.advice.hidden = !advice;
    r.advice.textContent = advice;
  }
  for (const [id, r] of v.rows) if (!seen.has(id)) { r.el.remove(); v.rows.delete(id); }
  // reorder only when needed: moving nodes would not reset scroll by itself, but skipping no-ops keeps hover/selection stable
  const want = ordered.map((it) => v.rows.get(it.id).el);
  const same = want.length === v.list.children.length && want.every((el, i) => v.list.children[i] === el);
  if (!same) v.list.append(...want);
}
