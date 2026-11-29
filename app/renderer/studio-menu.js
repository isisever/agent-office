// A small context menu with submenus (flyouts), reusable by any Studio menu.
//   openMenu({ x, y, items }) -> { close }
//   item: { label, onSelect?, checked?, disabled? }            a row; a click runs onSelect and closes the whole menu
//         { label, submenu: item[], disabled? }                 a row with a "›": opens a flyout to the right (left if it
//                                                               would overflow) on hover, click, Enter or ArrowRight
//         swatch (optional, on a row): a color chip before the label; a CSS color, or 'none' for an empty outlined chip
//         picker (optional): a free color row: a native <input type=color> chip plus the current hex; the menu stays open while
//                            the system picker is up and closes when a color is committed
//         { title }                                             a muted heading (not focusable)
// Keys: ArrowUp/Down move, ArrowRight/Enter open a submenu and focus its first row, ArrowLeft/Escape go back to the parent
// row (Escape on the top menu closes it). Only one menu is open at a time. Every text goes in with textContent.

import { flyoutPosition, stepIndex, FLYOUT_MARGIN, HOVER_INTENT_MS } from '../src/menu-flyout.mjs';

/** @typedef {{ label?: string, title?: string, onSelect?: () => void, checked?: boolean, swatch?: string, picker?: { value: string, onPick: (hex: string) => void }, disabled?: boolean, submenu?: MenuItem[] }} MenuItem */

/** @type {(() => void) | null} */
let closeCurrent = null;

/** @param {{ x: number, y: number, items: MenuItem[], onClose?: () => void, focusFirst?: boolean }} opts */
export function openMenu(opts) {
  closeCurrent?.();
  /** @type {{ el: HTMLElement, rows: { item: MenuItem, el: HTMLElement | null }[], idx: number, owner: HTMLElement | null }[]} */
  const stack = [];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const view = () => ({ width: window.innerWidth, height: window.innerHeight });

  let pickerUp = false;   // the native color picker is open: the window blur it causes must not close the menu
  const onBlur = () => { if (!pickerUp) close(); };
  function close() {
    clearTimeout(timer);
    for (const p of stack) p.el.remove();
    stack.length = 0;
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('resize', close);
    if (closeCurrent === close) closeCurrent = null;
    opts.onClose?.();
  }
  /** @param {Event} e */
  function onOutside(e) { const t = e.target; if (t instanceof Node && stack.some((p) => p.el.contains(t))) return; close(); }

  function setActive(/** @type {number} */ depth, /** @type {number} */ i) {
    const p = stack[depth];
    if (!p) return;
    p.idx = i;
    p.rows.forEach((r, k) => r.el?.classList.toggle('st-ctx-active', k === i));
    p.rows[i]?.el?.focus({ preventScroll: true });
  }
  function closeFrom(/** @type {number} */ depth) {
    while (stack.length > depth) {
      const p = /** @type {NonNullable<typeof stack[number]>} */ (stack.pop());
      p.el.remove();
      p.owner?.setAttribute('aria-expanded', 'false');
    }
  }
  /** Builds one menu panel (not yet placed). */
  function panel(/** @type {MenuItem[]} */ items, /** @type {HTMLElement | null} */ owner) {
    const depth = stack.length;
    const el = document.createElement('div');
    el.className = 'st-ctx';
    el.setAttribute('role', 'menu');
    const anyChecked = items.some((it) => it.checked !== undefined);
    /** @type {{ item: MenuItem, el: HTMLElement | null }[]} */
    const rows = [];
    items.forEach((item, i) => {
      if (item.title !== undefined) {
        const h = document.createElement('div');
        h.className = 'st-ctx-title';
        h.setAttribute('role', 'presentation');
        h.textContent = item.title;
        el.append(h);
        rows.push({ item, el: null });
        return;
      }
      const r = document.createElement('div');
      r.className = 'st-ctx-row' + (item.disabled ? ' st-ctx-disabled' : '');
      r.setAttribute('role', item.checked !== undefined ? 'menuitemradio' : 'menuitem');
      r.tabIndex = -1;
      if (item.checked !== undefined) r.setAttribute('aria-checked', String(item.checked));
      if (item.disabled) r.setAttribute('aria-disabled', 'true');
      if (anyChecked) {
        const c = document.createElement('span');
        c.className = 'st-ctx-check';
        c.setAttribute('aria-hidden', 'true');
        c.textContent = item.checked ? '✓' : '';
        r.append(c);
      }
      if (item.swatch) {
        const sw = document.createElement('span');
        sw.className = 'st-grp-tag' + (item.swatch === 'none' ? ' st-grp-none' : '');
        sw.setAttribute('aria-hidden', 'true');
        if (item.swatch !== 'none') sw.style.setProperty('--grp', item.swatch);
        r.append(sw);
      }
      /** @type {HTMLInputElement | null} */
      let colorInput = null;
      if (item.picker) {
        colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.className = 'st-grp-tag st-grp-custom';
        colorInput.value = item.picker.value;
        colorInput.setAttribute('aria-label', item.label || '');
        colorInput.tabIndex = -1;
        const pick = item.picker;
        const input = colorInput;
        input.addEventListener('click', () => { pickerUp = true; });
        input.addEventListener('change', () => { pickerUp = false; close(); pick.onPick(input.value.toLowerCase()); });
        r.append(input);
      }
      const label = document.createElement('span');
      label.className = 'st-ctx-label';
      label.textContent = item.label || '';
      r.append(label);
      if (item.picker) {
        const hex = document.createElement('span');
        hex.className = 'st-ctx-hex';
        hex.textContent = item.picker.value;
        r.append(hex);
        colorInput?.addEventListener('input', () => { hex.textContent = /** @type {HTMLInputElement} */ (colorInput).value; });
      }
      if (item.submenu) {
        r.setAttribute('aria-haspopup', 'menu');
        r.setAttribute('aria-expanded', 'false');
        const chev = document.createElement('span');
        chev.className = 'st-ctx-chevron';
        chev.setAttribute('aria-hidden', 'true');
        chev.textContent = '›';
        r.append(chev);
      }
      r.addEventListener('mouseenter', () => {
        if (item.disabled) return;
        clearTimeout(timer);
        setActive(depth, i);
        const deeper = stack.length > depth + 1;
        if (item.submenu) { if (!(deeper && stack[depth + 1]?.owner === r)) timer = setTimeout(() => openSub(depth, i, false), deeper ? HOVER_INTENT_MS : HOVER_INTENT_MS); }
        else if (deeper) timer = setTimeout(() => closeFrom(depth + 1), HOVER_INTENT_MS);
      });
      r.addEventListener('click', (e) => {
        e.stopPropagation();
        if (item.disabled) return;
        if (colorInput) { if (e.target !== colorInput) { pickerUp = true; colorInput.click(); } return; }
        if (item.submenu) { clearTimeout(timer); openSub(depth, i, false); return; }
        close();
        item.onSelect?.();
      });
      el.append(r);
      rows.push({ item, el: r });
    });
    el.addEventListener('mouseenter', () => clearTimeout(timer));   // reached the flyout: cancel a pending close
    document.body.append(el);
    stack.push({ el, rows, idx: -1, owner });
    return { el, depth };
  }
  const enabledOf = (/** @type {number} */ depth) => (stack[depth]?.rows || []).map((r) => Boolean(r.el) && !r.item.disabled);
  function openSub(/** @type {number} */ depth, /** @type {number} */ i, /** @type {boolean} */ focusFirst) {
    const parent = stack[depth];
    const row = parent?.rows[i];
    if (!parent || !row?.el || !row.item.submenu) return;
    if (stack.length > depth + 1 && stack[depth + 1]?.owner === row.el) { if (focusFirst) setActive(depth + 1, stepIndex(enabledOf(depth + 1), -1, 1)); return; }
    closeFrom(depth + 1);
    const { el } = panel(row.item.submenu, row.el);
    row.el.setAttribute('aria-expanded', 'true');
    const rc = row.el.getBoundingClientRect();
    const pc = parent.el.getBoundingClientRect();
    const pos = flyoutPosition(rc, pc, { width: el.offsetWidth, height: el.offsetHeight }, view());
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    if (focusFirst) setActive(depth + 1, stepIndex(enabledOf(depth + 1), -1, 1));
  }
  /** @param {KeyboardEvent} e */
  function onKey(e) {
    const depth = stack.length - 1;
    const p = stack[depth];
    if (!p) return;
    const k = e.key;
    const eat = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'ArrowDown' || k === 'ArrowUp') { eat(); const n = stepIndex(enabledOf(depth), p.idx, k === 'ArrowDown' ? 1 : -1); if (n >= 0) setActive(depth, n); }
    else if (k === 'Home' || k === 'End') { eat(); const n = stepIndex(enabledOf(depth), k === 'Home' ? -1 : 0, k === 'Home' ? 1 : -1); if (n >= 0) setActive(depth, n); }
    else if (k === 'ArrowRight' || k === 'Enter' || k === ' ') {
      eat();
      const row = p.rows[p.idx];
      if (!row?.el || row.item.disabled) return;
      if (row.item.submenu) openSub(depth, p.idx, true);
      else if (k !== 'ArrowRight') { close(); row.item.onSelect?.(); }
    } else if (k === 'ArrowLeft' || k === 'Escape') {
      eat();
      if (depth === 0) { if (k === 'Escape') close(); return; }
      const owner = p.owner;
      closeFrom(depth);
      owner?.focus({ preventScroll: true });
    } else if (k === 'Tab') close();
  }

  const root = panel(opts.items, null);
  const w = root.el.offsetWidth, h = root.el.offsetHeight, v = view();
  root.el.style.left = `${Math.max(FLYOUT_MARGIN, Math.min(opts.x, v.width - w - FLYOUT_MARGIN))}px`;
  root.el.style.top = `${Math.max(FLYOUT_MARGIN, Math.min(opts.y, v.height - h - FLYOUT_MARGIN))}px`;
  document.addEventListener('mousedown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', onBlur);
  window.addEventListener('resize', close);
  closeCurrent = close;
  if (opts.focusFirst) { const i = root.rows.findIndex((r) => r.el); if (i >= 0) setActive(0, i); }
  return { close };
}
