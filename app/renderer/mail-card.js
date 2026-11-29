// The mail card under a chat (send step): a draft the session wrote, waiting for the person. Only a click on Send
// sends (api.mail.send); nothing here sends by itself.
import { t } from './i18n.js';
import { draftsForTab, bodyPreview, formatSize } from '../src/mail-card-model.mjs';

/** @param {{ ptyId: string, h: Function }} o */
export function mountMailCard({ ptyId, h }) {
  const mail = /** @type {any} */ (window).agentOffice?.mail;
  const el = h('div', { class: 'chat-mail-cards' });
  el.hidden = true;
  const dismissed = new Set();
  const notes = new Map();   // draft id → text of the last failed click
  let drafts = [];
  const draw = () => {
    const mine = draftsForTab(drafts, ptyId).filter((d) => !dismissed.has(d.id));
    el.replaceChildren(...mine.map(card));
    el.hidden = !mine.length;
  };
  const card = (d) => {
    const pv = bodyPreview(d.body, 3);
    const note = h('div', { class: 'chat-mail-note', hidden: 'true' });
    const say = (text) => { note.textContent = text; note.hidden = !text; };
    const err = (r) => t('mail.card.failed', { reason: t(`mail.error.${r?.error || 'failed'}`) });
    const sendBtn = h('button', { class: 'chat-send', onclick: async () => {
      if (!confirm(t('mail.sendConfirm', { n: d.to.length + (d.cc?.length || 0), from: d.from, subject: d.subject }))) return;
      sendBtn.disabled = true; say('');
      const r = await mail.send(d.id).catch(() => ({ ok: false, error: 'failed' }));
      if (!r?.ok) { notes.set(d.id, err(r)); sendBtn.disabled = false; say(notes.get(d.id)); }
    } }, t('mail.send'));
    const discardBtn = h('button', { class: 'chat-cancel', onclick: async () => {
      discardBtn.disabled = true;
      const r = await mail.discard(d.id).catch(() => null);
      if (!r?.ok) { discardBtn.disabled = false; say(err(r)); }
    } }, t('mail.discard'));
    const head = h('div', { class: 'chat-menu-title' }, t('mail.card.title'));
    const rows = [
      h('div', { class: 'chat-mail-row' }, h('b', {}, `${t('mail.from')}: `), d.from),
      h('div', { class: 'chat-mail-row' }, h('b', {}, `${t('mail.to')}: `), (d.to || []).join(', ')),
      h('div', { class: 'chat-mail-row chat-mail-subject' }, d.subject),
      h('div', { class: 'chat-mail-body' }, ...pv.lines.map((l) => h('div', {}, l || ' ')), pv.more ? h('div', {}, t('mail.card.moreLines')) : null),
    ];
    if (d.attachments?.length) rows.push(h('ul', { class: 'chat-mail-files', 'aria-label': t('mail.card.attachments') }, ...d.attachments.map((a) => h('li', {}, `${a.name} (${formatSize(a.size)})`))));
    if (d.status === 'sent') return h('div', { class: 'chat-mail-card sent' }, head, ...rows, h('div', { class: 'chat-mail-note' }, t('mail.card.sent')),
      h('div', { class: 'chat-opts' }, h('button', { class: 'chat-cancel', onclick: () => { dismissed.add(d.id); draw(); } }, t('mail.card.dismiss'))));
    if (d.status === 'sending') { sendBtn.disabled = true; sendBtn.textContent = t('mail.sending'); discardBtn.disabled = true; }
    if (d.status === 'failed') say(t('mail.card.failed', { reason: t(`mail.error.${d.error || 'failed'}`) }));
    const retry = d.status === 'failed' ? h('button', { class: 'chat-send', onclick: async () => { const r = await mail.retry(d.id).catch(() => null); if (!r?.ok) say(err(r)); } }, t('mail.retry')) : null;
    return h('div', { class: `chat-mail-card ${d.status}` }, head, ...rows, note,
      h('div', { class: 'chat-opts' }, retry || sendBtn, discardBtn));
  };
  const off = mail?.onOutbox?.((v) => { drafts = Array.isArray(v?.drafts) ? v.drafts : []; draw(); });
  mail?.outbox?.().then((v) => { drafts = Array.isArray(v?.drafts) ? v.drafts : []; draw(); }).catch(() => {});
  return { el, destroy() { off?.(); } };
}
