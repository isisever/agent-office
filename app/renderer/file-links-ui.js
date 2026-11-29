// Studio chat file links (src/file-links.mjs): a path in an assistant message that exists becomes a link (click: open
// with the default app; right click: Show in Finder / Copy path) and a document gets a compact card under the message.
// The path text always stays text; nothing is linked until the main process confirms the file or folder exists.
import { t } from './i18n.js';
import { icon } from './studio-icons.js';
import { openMenu } from './studio-menu.js';
import { codePath, splitPaths, sizeText } from '../src/file-links.mjs';

/** @type {Map<string, { at: number, info: Promise<any> }>} */
const cache = new Map();
const TTL_MS = 15000;
const MAX_PER_MESSAGE = 12;

/** Only Studio links files. */
const active = () => document.body.classList.contains('studio') && !!window.agentOffice?.file;

/** @param {string} path */
function stat(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.info;
  const info = Promise.resolve(window.agentOffice.file.stat(path)).catch(() => null);
  cache.set(path, { at: Date.now(), info });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return info;
}

/** Click: open with the default app when the policy allows, else show in Finder. @param {string} path @param {any} info */
function act(path, info) {
  const api = window.agentOffice.file;
  return info.open ? api.open(path) : api.reveal(path);
}

/** @param {string} path @param {any} info @param {MouseEvent} e */
function menu(path, info, e) {
  e.preventDefault();
  const api = window.agentOffice.file;
  /** @type {any[]} */
  const items = [];
  if (info.open) items.push({ label: t('chat.file.open'), onSelect: () => { api.open(path); } });
  items.push({ label: t('chat.file.reveal'), onSelect: () => { api.reveal(path); } });
  items.push({ label: t('chat.file.copy'), onSelect: () => { navigator.clipboard.writeText(path).catch(() => {}); } });
  openMenu({ x: e.clientX, y: e.clientY, items });
}

/**
 * The nodes for a text run: plain text, with each absolute path as a pending span (decorated by linkFiles).
 * @param {string} text @returns {Node[]}
 */
export function pathNodes(text) {
  if (!active()) return [document.createTextNode(text)];
  return splitPaths(text).map((p) => {
    if (!('path' in p)) return document.createTextNode(p.text);
    const span = document.createElement('span');
    span.dataset.fpath = p.path;
    span.textContent = p.text;
    return span;
  });
}

/** Marks an inline code element as a path candidate when its whole text is one. @param {HTMLElement} code @param {string} text */
export function markCode(code, text) {
  const p = active() ? codePath(text) : null;
  if (p) code.dataset.fpath = p;
}

/** The file card: icon, name, size, Open and Show in Finder. @param {string} path @param {any} info */
function card(path, info) {
  const mk = (/** @type {string} */ tag, /** @type {string} */ cls, /** @type {string} */ text = '') => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  const btn = (/** @type {string} */ label, /** @type {() => void} */ fn) => {
    const b = /** @type {HTMLButtonElement} */ (mk('button', 'chat-fcard-btn', label));
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  const el = mk('div', 'chat-fcard');
  el.title = path;
  const ic = mk('span', 'chat-fcard-icon');
  ic.append(icon('file', 18));
  const text = mk('span', 'chat-fcard-text');
  text.append(mk('span', 'chat-fcard-name', info.name), mk('span', 'chat-fcard-meta', `${info.ext ? info.ext.toUpperCase() + ' · ' : ''}${sizeText(info.size)}`));
  const actions = mk('span', 'chat-fcard-actions');
  if (info.open) actions.append(btn(t('chat.file.open'), () => { window.agentOffice.file.open(path); }));
  actions.append(btn(t('chat.file.reveal'), () => { window.agentOffice.file.reveal(path); }));
  el.append(ic, text, actions);
  el.addEventListener('contextmenu', (e) => menu(path, info, e));
  return el;
}

/**
 * Checks every candidate under `root` and links those that exist; documents get a card under the message.
 * @param {HTMLElement} root
 */
export function linkFiles(root) {
  if (!active()) return;
  const spots = /** @type {HTMLElement[]} */ ([...root.querySelectorAll('[data-fpath]')]).slice(0, 60);
  if (!spots.length) return;
  const paths = [...new Set(spots.map((s) => s.dataset.fpath || ''))].slice(0, MAX_PER_MESSAGE);
  Promise.all(paths.map(async (/** @type {string} */ p) => /** @type {[string, any]} */ ([p, await stat(p)]))).then((rows) => {
    const found = new Map(rows.filter((r) => r[1]));
    for (const s of spots) {
      const p = s.dataset.fpath || '', info = found.get(p);
      if (!info) continue;
      s.classList.add('chat-flink');
      s.tabIndex = 0;
      s.setAttribute('role', 'link');
      s.title = info.open ? t('chat.file.openHint') : t('chat.file.revealHint');
      s.addEventListener('click', (e) => { e.preventDefault(); act(p, info); });
      s.addEventListener('keydown', (e) => { if (e.key === 'Enter') act(p, info); });
      s.addEventListener('contextmenu', (e) => menu(p, info, e));
    }
    const cards = [...found].filter(([, i]) => i.card && i.kind === 'file');
    if (cards.length) {
      const box = document.createElement('div');
      box.className = 'chat-fcards';
      box.append(...cards.map(([p, i]) => card(p, i)));
      root.append(box);
    }
  });
}
