// The permission-mode picker: a button + listbox popover with an (i) tooltip per row, replacing a native <select>.
// The <select> stays in the DOM (hidden) as the state holder, so syncSelect(), `.value`, `.disabled` and the
// `change` listeners of its owner keep working; the owner calls refresh() after every syncSelect().
import { t, hasText } from './i18n.js';
import { MODE_TONE, ADVANCED_MODES, FULL_ACCESS } from '../src/mode-picker-model.mjs';

let uid = 0;
const mk = (/** @type {string} */ tag, /** @type {Record<string, any>} */ props = {}, /** @type {any[]} */ ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.filter((x) => x != null));
  return e;
};
const T = (/** @type {string} */ key, /** @type {string} */ fallback = '') => (hasText(key) ? t(key) : fallback);

/** One shared tooltip bubble, kept inside the window. */
function tooltip() {
  let el = document.getElementById('mode-tip');
  if (!el) { el = mk('div', { id: 'mode-tip', class: 'mode-tip', role: 'tooltip', hidden: true }); document.body.append(el); }
  return el;
}

/** Asks once before Full access (an in-page dialog; resolves true on confirm). */
export function confirmFullAccess() {
  return new Promise((resolve) => {
    const prev = /** @type {HTMLElement | null} */ (document.activeElement);
    const done = (/** @type {boolean} */ v) => { back.remove(); prev?.focus?.(); resolve(v); };
    const ok = mk('button', { class: 'mode-dlg-ok', type: 'button', onclick: () => done(true) }, t('chat.pick.fullAccessConfirm.ok'));
    const cancel = mk('button', { class: 'mode-dlg-cancel', type: 'button', onclick: () => done(false) }, t('chat.pick.fullAccessConfirm.cancel'));
    const dlg = mk('div', { class: 'mode-dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'mode-dlg-t', 'aria-describedby': 'mode-dlg-b' },
      mk('h3', { id: 'mode-dlg-t' }, t('chat.pick.fullAccessConfirm.title')), mk('p', { id: 'mode-dlg-b' }, t('chat.pick.fullAccessConfirm.body')),
      mk('div', { class: 'mode-dlg-row' }, cancel, ok));
    const back = mk('div', { class: 'mode-dlg-back', onmousedown: (/** @type {MouseEvent} */ e) => { if (e.target === back) done(false); } }, dlg);
    back.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === ok ? cancel : ok).focus(); }
    });
    document.body.append(back);
    cancel.focus();   // the safe answer has the focus
  });
}

/**
 * @param {HTMLSelectElement} select the state holder (its options: value + label, in display order)
 * @param {{ confirm?: () => Promise<boolean> }} [opts]
 * @returns {{ root: HTMLElement, refresh: () => void }}
 */
export function modePicker(select, opts = {}) {
  const id = `mp${++uid}`;
  select.classList.add('mode-held');   // kept in the DOM as the state holder, never shown
  select.tabIndex = -1;
  const caption = mk('span', { class: 'mode-cap' });
  const dot = mk('span', { class: 'mode-dot', 'aria-hidden': 'true' });
  const chip = /** @type {HTMLButtonElement} */ (mk('button', { class: 'mode-chip', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, dot, caption));
  const chipInfo = mk('button', { class: 'mode-i', type: 'button', 'aria-expanded': 'false' }, 'i');
  const list = mk('ul', { class: 'mode-list', role: 'listbox', id: `${id}-l`, hidden: true });
  const root = mk('span', { class: 'mode-picker' }, chip, chipInfo, list);
  select.after(root);
  const tip = tooltip();
  let tipFor = /** @type {HTMLElement | null} */ (null);
  const rows = () => /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.mode-row')]);
  const label = (/** @type {string} */ m) => T(`chat.pick.mode.${m}`, m);
  const info = (/** @type {string} */ m, /** @type {boolean} */ state) => {
    const base = T(`chat.pick.modeInfo.${m}`);
    const extra = state ? T(`chat.pick.modeInfoState.${m}`) : '';
    return [base, extra].filter(Boolean).join(' ');
  };
  const infoLabel = (/** @type {string} */ m) => T('chat.pick.modeInfoLabel', 'About {mode}').replace('{mode}', label(m));

  function hideTip() {
    tip.hidden = true; tipFor?.setAttribute('aria-expanded', 'false'); tipFor = null;
  }
  function showTip(/** @type {HTMLElement} */ anchor, /** @type {string} */ body) {
    tipFor?.setAttribute('aria-expanded', 'false');
    tipFor = anchor; anchor.setAttribute('aria-expanded', 'true');
    tip.id = 'mode-tip'; tip.textContent = body; tip.hidden = false;
    anchor.setAttribute('aria-describedby', 'mode-tip');
    const r = anchor.getBoundingClientRect(); const w = tip.offsetWidth; const h = tip.offsetHeight;
    const left = r.right + 8 + w > window.innerWidth ? Math.max(8, r.left - 8 - w) : r.right + 8;   // flip left near the edge
    const top = Math.min(Math.max(8, r.top - 4), window.innerHeight - h - 8);
    tip.style.left = `${left}px`; tip.style.top = `${top}px`;
  }
  const toggleTip = (/** @type {HTMLElement} */ a, /** @type {string} */ body) => (tipFor === a ? hideTip() : showTip(a, body));

  function close(/** @type {boolean} */ refocus = true) {
    if (list.hidden) return;
    list.hidden = true; hideTip(); chip.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', outside, true);
    if (refocus) chip.focus();
  }
  function outside(/** @type {Event} */ e) {
    const el = /** @type {Node} */ (e.target);
    if (!root.contains(el) && !tip.contains(el)) close(false);
  }
  async function pick(/** @type {string} */ m) {
    close();
    if (m === select.value) return;
    if (m === FULL_ACCESS && !(await (opts.confirm || confirmFullAccess)())) return;
    select.value = m;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    refresh();
  }
  function open() {
    if (select.disabled || !list.hidden) return;
    list.hidden = false; chip.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', outside, true);
    (rows().find((r) => r.dataset.value === select.value) || rows()[0])?.focus();
  }
  function build() {
    const key = [...select.options].map((o) => `${o.value}\u0001${o.textContent}`).join('\u0002') + (select.dataset.mpLang || '');
    if (list.dataset.key === key) return;
    list.dataset.key = key;
    const kids = [];
    let sep = false;
    for (const o of select.options) {
      if (o.hidden) continue;
      const m = o.value;
      if (ADVANCED_MODES.includes(m) && !sep) { sep = true; kids.push(mk('li', { class: 'mode-sep', role: 'presentation' }, T('chat.pick.advanced', 'Advanced'))); }
      const rec = m === 'auto' ? mk('span', { class: 'mode-rec' }, T('chat.pick.recommended', 'recommended')) : null;
      const row = mk('button', { class: 'mode-row', type: 'button', role: 'option', tabindex: '-1', 'data-value': m, 'data-tone': MODE_TONE[m] || 'neutral', 'aria-selected': 'false' },
        mk('span', { class: 'mode-dot', 'aria-hidden': 'true' }), mk('span', { class: 'mode-name' }, o.textContent || label(m)), rec);
      const i = !m ? null : mk('button', { class: 'mode-i', type: 'button', tabindex: '-1', 'aria-label': infoLabel(m), 'aria-expanded': 'false', 'data-value': m }, 'i');
      i?.addEventListener('blur', () => i.setAttribute('tabindex', '-1'));   // ArrowRight made it tabbable: back out of the Tab order
      row.addEventListener('click', () => pick(m));
      row.addEventListener('focus', () => { if (!m) return hideTip(); row.setAttribute('aria-describedby', 'mode-tip'); showTip(row, info(m, false)); });
      row.addEventListener('blur', () => { if (tipFor === row) hideTip(); });
      if (i) {
      i.addEventListener('click', (e) => { e.stopPropagation(); toggleTip(i, info(m, false)); });
      i.addEventListener('mouseenter', () => showTip(i, info(m, false)));
      i.addEventListener('mouseleave', () => { if (tipFor === i && document.activeElement !== i) hideTip(); });
      }
      kids.push(mk('li', { class: 'mode-item', role: 'presentation' }, row, i));
    }
    list.replaceChildren(...kids);
  }
  list.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    const rs = rows(); const cur = /** @type {HTMLElement} */ (document.activeElement);
    const idx = rs.indexOf(cur);
    const isInfo = cur?.classList?.contains('mode-i');
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') close(false);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const base = isInfo ? rs.findIndex((r) => r.dataset.value === cur.dataset.value) : idx;
      const next = rs[(base + (e.key === 'ArrowDown' ? 1 : rs.length - 1)) % rs.length];
      next?.focus();
    } else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); rs[e.key === 'Home' ? 0 : rs.length - 1]?.focus(); }
    else if (e.key === 'ArrowRight' && idx >= 0) { e.preventDefault(); /** @type {HTMLElement | null} */ (cur.nextElementSibling)?.removeAttribute('tabindex'); /** @type {HTMLElement | null} */ (cur.nextElementSibling)?.focus(); }
    else if (e.key === 'ArrowLeft' && isInfo) { e.preventDefault(); /** @type {HTMLElement | null} */ (cur.previousElementSibling)?.focus(); }
    else if ((e.key === 'Enter' || e.key === ' ') && isInfo) { e.preventDefault(); toggleTip(cur, info(cur.dataset.value || '', false)); }
  });
  chip.addEventListener('click', () => (list.hidden ? open() : close()));
  chip.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); } });
  chipInfo.addEventListener('click', () => toggleTip(chipInfo, info(select.value, true)));
  chipInfo.addEventListener('mouseenter', () => showTip(chipInfo, info(select.value, true)));
  chipInfo.addEventListener('mouseleave', () => { if (tipFor === chipInfo && document.activeElement !== chipInfo) hideTip(); });
  chipInfo.addEventListener('blur', () => { if (tipFor === chipInfo) hideTip(); });
  chipInfo.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });

  function refresh() {
    build();
    const m = select.value;
    const known = [...select.options].some((o) => o.value === m);
    root.hidden = select.hidden;
    root.dataset.tone = MODE_TONE[m] || 'neutral';
    const mismatch = m === FULL_ACCESS ? (select.dataset.mismatch || '') : '';   // Full access picked, another mode in force
    root.classList.toggle('warn', m === FULL_ACCESS);
    root.classList.toggle('mismatch', Boolean(mismatch));   // persistent warning while Full access is active
    caption.textContent = m ? T(`chat.pick.modeChip.${m}`, [...select.options].find((o) => o.value === m)?.textContent || m) : (select.options[0]?.textContent || '');
    if (mismatch) caption.textContent = `${caption.textContent} (${T('chat.pick.modeMismatchShort', 'not active')}: ${label(mismatch)})`;
    chip.disabled = select.disabled;
    const full = m === FULL_ACCESS;
    chip.title = mismatch ? T('chat.pick.modeMismatch', 'Full access is not active in this session ({mode}).').replace('{mode}', mismatch) : select.title || (full ? T('chat.pick.fullAccessOn') : '');
    chip.setAttribute('aria-label', `${T('chat.pick.modeTitle', 'Permission mode')}: ${full ? T('chat.pick.fullAccessWarn', label(m)) : known && m ? label(m) : caption.textContent}`);
    chipInfo.hidden = !m || !known;
    chipInfo.setAttribute('aria-label', m ? infoLabel(m) : '');
    for (const r of rows()) r.setAttribute('aria-selected', String(r.dataset.value === m));
    if (select.disabled) close(false);
  }
  refresh();
  return { root, refresh };
}
