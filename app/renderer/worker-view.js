// Studio: a finished worker's (sub-agent's) own transcript, read-only. The chat view (renderer/chat.js) fed by
// studio:workerRead instead of a tab's transcript; no composer (a source without send()). Same frame as remote-view.js.
import { mountChat } from './chat.js';

/** @param {{ api: any, t: (k: string, v?: any) => string, onChange?: () => void }} o */
export function mountWorkerView({ api, t, onChange = () => {} }) {
  /** @type {any} */ let cur = null;
  const mk = (/** @type {string} */ tag, /** @type {string} */ cls) => { const e = document.createElement(tag); e.className = cls; return e; };
  const title = mk('span', 'rv-title');
  const closeBtn = mk('button', 'rv-close');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => close());
  const head = mk('div', 'rv-head');
  const hint = mk('div', 'rv-hint');
  head.append(title, closeBtn);
  const body = mk('div', 'rv-body');
  const el = mk('div', 'remote-view rv-inline rv-ro worker-view');
  el.hidden = true;
  el.append(head, hint, body);
  (document.getElementById('terminal') || document.body).append(el);
  window.addEventListener('ao:local-select', () => close());

  function close() {
    if (!cur) return;
    cur.chat?.hide?.();
    body.replaceChildren();
    cur = null;
    el.hidden = true;
    onChange();
  }
  /** @param {{ projectId: string, sessionId: string, agentId: string, label: string, parent?: boolean }} o */
  function open(o) {
    close();
    const host = mk('div', 'chat-host');
    body.append(host);
    const mine = { ...o, chat: /** @type {any} */ (null) };
    cur = mine;
    const source = { read: async (/** @type {any} */ cursor) => {
      const r = await api.studio.workerRead(o.projectId, o.sessionId, o.agentId, cursor).catch(() => null);
      if (!r || r.gone) return { sid: '', cursor: null, items: [], reset: true, more: false };
      if (cur === mine && typeof r.agent === 'boolean') hint.hidden = r.agent;
      return r;
    } };
    title.textContent = o.label;
    hint.textContent = t('studio.workerParent');
    hint.hidden = !o.parent;
    closeBtn.title = t('hq.remoteView.close');
    closeBtn.setAttribute('aria-label', t('hq.remoteView.close'));
    mine.chat = mountChat(host, { ptyId: '', onTerminal: () => {}, screen: () => [], source });
    mine.chat.show();
    el.hidden = false;
    onChange();
  }
  return { open, close, active: () => Boolean(cur), isOpenAgent: (/** @type {string} */ projectId, /** @type {string} */ agentId) => Boolean(cur && cur.projectId === projectId && cur.agentId === agentId) };
}
