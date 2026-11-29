// Pure helpers for the chat's mail card (renderer/mail-card.js): which drafts belong to a tab, the body preview, sizes.
export const SENT_SHOW_MS = 10 * 60 * 1000;

/** Drafts of one session's tab worth a card: pending, sending, failed, and recently sent. Newest first. */
export function draftsForTab(drafts, ptyId, now = Date.now()) {
  if (!Array.isArray(drafts) || !ptyId) return [];
  const id = String(ptyId);
  return drafts.filter((d) => d && (d.tab === id || d.staffId === `s:${id}`)
    && (['pending', 'sending', 'failed'].includes(d.status) || (d.status === 'sent' && now - (d.sentAt || d.createdAt || 0) < SENT_SHOW_MS)));
}

/** The first `n` non-empty-trailing lines of a body, and whether more follow. */
export function bodyPreview(body, n = 3) {
  const lines = String(body || '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return { lines: lines.slice(0, n), more: lines.length > n };
}

export function formatSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}
