// The title bar's account-quota menu (next to Keep awake): a compact chip with the 5-hour and weekly usage of the active
// project's account,
// and a dropdown with one block per account (5-hour and weekly bars with their reset time). It reads the account
// list the sidebar's accounts panel already renders (no new IPC, no polling of its own: the app calls sync() whenever
// the list changes, and the list is refreshed once when the menu opens).

import { icon } from './studio-icons.js';
import { chipReading, resetTimer, levelOf, blocksOf, resetDuration, chipVisible } from '../src/quota-menu.mjs';

const NAME_KEY = { fiveHour: 'sidebar.fiveHourName', week: 'sidebar.weekName', limit: 'sidebar.limitName' };

/**
 * @param {{ button: HTMLElement | null, t: (key: string, vars?: Record<string, any>) => string,
 *   accounts: () => any[], activeAccountId: () => string | null, refresh: () => Promise<any>, openAccounts: () => void }} o
 */
export function mountQuotaMenu({ button, t, accounts, activeAccountId, refresh, openAccounts }) {
  if (!button) return null;
  const pctLabel = document.createElement('span');
  pctLabel.className = 'qm-pct';
  button.replaceChildren(icon('gauge', 15), pctLabel);
  const menu = document.createElement('div');
  menu.className = 'qm-menu';
  menu.setAttribute('role', 'dialog');
  menu.hidden = true;
  document.body.append(menu);
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');

  const expiry = resetTimer(() => { sync(); if (!menu.hidden) render(); });

  function sync() {
    const list = accounts();
    button.hidden = !chipVisible(list);
    if (button.hidden) close();
    const now = Date.now();
    const c = chipReading(list, activeAccountId(), now);
    expiry.schedule(c?.nextResetAt, now);
    button.dataset.level = levelOf(c?.max);
    const known = c?.max != null;
    const value = (w) => (w?.pct == null ? '\u2013' : t('sidebar.pct', { pct: w.pct }));
    pctLabel.textContent = c ? t('app.quotaChip', { five: value(c.fiveHour), week: value(c.week) }) : '';
    pctLabel.hidden = !c;
    const line = (name, w) => {
      if (w?.pct == null) return `${name}: ${t(w?.reset ? 'app.quotaStale' : 'app.quotaUnknown')}`;
      const left = resetDuration(w.resetsAt, now);
      return `${name}: ${value(w)}${left ? ' \u00b7 ' + t('app.quotaResetsIn', { when: left }) : ''}`;
    };
    button.title = !c ? t('app.quotaTitle') : [
      `${t('app.quotaTitle')} \u00b7 ${c.account.label}`,
      line(t('sidebar.fiveHourName'), c.fiveHour),
      line(t('sidebar.weekName'), c.week),
      c.limit && c.fiveHour?.pct == null && c.week?.pct == null ? line(t('sidebar.limitName'), c.limit) : '',
      known ? t('sidebar.measuredAt', { time: new Date(c.account.usage.updatedAt).toLocaleString(document.documentElement.lang || undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }) : '',
      t('app.quotaSource'),
    ].filter(Boolean).join('\n');
    button.setAttribute('aria-label', button.title);
  }

  function bar(w, now) {
    const row = document.createElement('div');
    row.className = 'qm-row';
    row.dataset.level = levelOf(w.pct);
    const name = document.createElement('span');
    name.className = 'qm-name';
    name.textContent = t(NAME_KEY[w.key]);
    const track = document.createElement('span');
    track.className = 'qm-bar';
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    if (w.pct != null) track.setAttribute('aria-valuenow', String(w.pct));
    track.setAttribute('aria-label', name.textContent);
    const fill = document.createElement('span');
    fill.style.width = `${w.pct ?? 0}%`;
    track.append(fill);
    const pct = document.createElement('span');
    pct.className = 'qm-val';
    pct.textContent = w.pct == null ? '\u2013' : t('sidebar.pct', { pct: w.pct });
    const when = document.createElement('span');
    when.className = 'qm-when';
    const left = resetDuration(w.resetsAt, now);
    when.textContent = w.reset ? t('app.quotaStale') : left ? t('app.quotaResetsIn', { when: left }) : '';
    row.append(name, track, pct, when);
    return row;
  }

  function render() {
    const now = Date.now();
    const blocks = blocksOf(accounts(), activeAccountId(), now);
    const parts = blocks.map((b) => {
      const box = document.createElement('div');
      box.className = 'qm-acct' + (b.active ? ' active' : '');
      const head = document.createElement('div');
      head.className = 'qm-head';
      const label = document.createElement('span');
      label.className = 'qm-label';
      label.textContent = b.label;
      head.append(label);
      if (b.engine && b.engine !== 'claude') {
        const eng = document.createElement('span');
        eng.className = 'qm-engine';
        eng.textContent = b.engine;
        head.append(eng);
      }
      if (b.active) {
        const mark = document.createElement('span');
        mark.className = 'qm-active';
        mark.textContent = t('app.quotaActive');
        head.append(mark);
      }
      box.append(head, ...b.windows.map((w) => bar(w, now)));
      return box;
    });
    if (!parts.length) {
      const none = document.createElement('div');
      none.className = 'qm-empty';
      none.textContent = t('app.quotaNone');
      parts.push(none);
    }
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'qm-all';
    all.textContent = t('app.quotaAll');
    all.addEventListener('click', () => { close(); openAccounts(); });
    menu.replaceChildren(...parts, all);
  }

  function close(focus = false) {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focus) button.focus();
  }
  function open() {
    render();
    const r = button.getBoundingClientRect();
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    /** @type {HTMLElement | null} */ (menu.querySelector('.qm-all'))?.focus();
    // The account list is local state; re-read it once so the bars are current, then redraw if still open.
    Promise.resolve(refresh()).then(() => { if (!menu.hidden) render(); sync(); }).catch((e) => console.error(e));
  }
  button.addEventListener('click', () => (menu.hidden ? open() : close()));
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); close(true); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); close(true); }
  }, true);
  window.addEventListener('resize', () => close());
  document.addEventListener('mousedown', (e) => {
    if (menu.hidden) return;
    const n = /** @type {Node} */ (e.target);
    if (!menu.contains(n) && !button.contains(n)) close();
  });
  window.addEventListener('blur', () => close());
  sync();
  return { sync };
}
