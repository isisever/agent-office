// Office Team chat list (Phase 3c): every staff member with avatar, name, role and the last chat line. Shared by the
// Office sidebar (a section under HQ) and Studio (a Team pin under HQ). Clicking a row opens the member's chat line
// (pty `team:<staffId>`) in the main pane; Manage opens the member editor. Texts from main go in with textContent.

import { fillAvatar } from './avatar-view.js';

const initialsOf = (/** @type {string} */ name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';

/**
 * @param {{ t: (k: string, v?: any) => string, api: any, onOpen: (id: string) => void, onManage: (id: string) => void, size?: number, onRows?: (rows: any[]) => void }} o
 */
export function mountTeamChats({ t, api, onOpen, onManage, size = 30, onRows }) {
  const root = document.createElement('div');
  root.className = 'tc-list';
  let active = '';
  /** @type {any[]} */ let rows = [];
  let lastSig = '';
  function draw() {
    root.replaceChildren();
    if (!rows.length) {
      const e = document.createElement('div');
      e.className = 'tc-empty';
      e.textContent = t('teamChats.empty');
      root.append(e);
      return;
    }
    for (const m of rows) {
      const row = document.createElement('div');
      row.className = `tc-row${m.id === active ? ' active' : ''}`;
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.dataset.staff = m.id;
      row.onclick = () => onOpen(m.id);
      row.onkeydown = (ev) => { if (ev.key === 'Enter') onOpen(m.id); };
      const av = document.createElement('span');
      av.className = 'tc-av';
      fillAvatar(av, m.avatar, initialsOf(m.name), size);
      const body = document.createElement('span');
      body.className = 'tc-body';
      const top = document.createElement('span');
      top.className = 'tc-top';
      const name = document.createElement('span');
      name.className = 'tc-name';
      name.textContent = m.name;
      const role = document.createElement('span');
      role.className = 'tc-role';
      role.textContent = m.role;
      top.append(name, role);
      const prev = document.createElement('span');
      prev.className = 'tc-preview';
      prev.textContent = m.preview ? (m.mine ? `${t('teamChats.you')}: ${m.preview}` : m.preview) : t('teamChats.noChat');
      body.append(top, prev);
      const manage = document.createElement('button');
      manage.className = 'tc-manage';
      manage.type = 'button';
      manage.textContent = t('teamChats.manage');
      manage.onclick = (ev) => { ev.stopPropagation(); onManage(m.id); };
      row.append(av, body, manage);
      root.append(row);
    }
  }
  async function refresh() {
    try {
      const list = await api.team?.chats?.();
      if (!Array.isArray(list)) return;
      const next = [...list].sort((a, b) => (b.at || 0) - (a.at || 0) || String(a.name).localeCompare(String(b.name)));
      const sig = JSON.stringify(next);
      if (sig === lastSig) return;   // unchanged: keep the DOM (and the focus) as it is
      lastSig = sig;
      rows = next;
      draw();
      onRows?.(rows);
    } catch (e) { console.error(e); }
  }
  return { node: root, refresh, setActive: (/** @type {string} */ id) => { if (id === active) return; active = id; draw(); }, get: (/** @type {string} */ id) => rows.find((r) => r.id === id) || null, count: () => rows.length };
}
