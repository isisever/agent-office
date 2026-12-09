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
  if (it.status === 'uploaded' || it.status === 'restored' || it.status === 'skipped-unchanged') return 100;
  if (it.status === 'uploading') return typeof it.uploadedPct === 'number' ? it.uploadedPct : null;
  if (it.status === 'downloading') return typeof it.downloadedPct === 'number' ? it.downloadedPct : null;
  if (it.status === 'extracting') return 100;
  return it.status === 'waiting' || it.status === 'packing' ? 0 : null;
}

/** Status text of one item. An uploading item without a readable percentage is "handed to iCloud". @param {any} it @param {(k: string, v?: any) => string} t */
export function itemStatusText(it, t) {
  if (it.status === 'uploading') return it.uploadedPct === undefined ? t('icloud.st_handed') : t('icloud.st_uploading', { pct: it.uploadedPct });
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
    if (job.pendingUpload || job.phase === 'uploading') parts.push(t('icloud.sumWaitingUpload'));
    return parts.join(', ');
  }
  const base = t('icloud.jobSummary', { done: job.done, total: job.total, bytesDone: fmtBytes(job.bytesDone), bytesTotal: fmtBytes(job.bytesTotal), left: fmtBytes(Math.max(0, job.bytesTotal - job.bytesDone)) });
  return job.failed ? `${base}, ${t('icloud.sumFailed', { failed: job.failed })}` : base;
}

/** Whether the top-bar chip shows: a job runs, or iCloud is still uploading the archives of a backup. @param {any} job */
export const chipVisible = (job) => !!job && (job.running || job.phase === 'uploading');

/** "iCloud ↑ 40%" for backups, "iCloud ↓ 3/10" for restores. @param {any} job @param {(k: string, v?: any) => string} t */
export function chipText(job, t) {
  if (job.kind === 'restore') return t('icloud.chipDown', { done: job.done, total: job.total });
  const pct = job.bytesTotal > 0 ? Math.min(100, Math.floor((job.bytesDone * 100) / job.bytesTotal)) : 0;
  return t('icloud.chipUp', { pct });
}
