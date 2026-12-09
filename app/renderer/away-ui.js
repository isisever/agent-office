// Away mode UI (Studio Settings, the Office popup and the title bar button). The main process owns the state
// (api.away.state/set/setPin/onState); this file only draws it. The PIN is read from two inputs, sent once and the
// inputs are cleared at once: it is never kept in a variable, the DOM after submit, or any renderer state.

import { icon } from './studio-icons.js';

const PIN_RE = /^\d{4,8}$/;

/** @returns {any} the preload's away namespace, or null when this build has none (plain browser) */
/** The refusal text for a failed away.set result.
 * @param {(key: string) => string} t
 * @param {{ reason?: string }} r */
function refusalText(t, r) {
  if (r.reason === 'no-unlock' || r.reason === 'no-pin') return t('away.needPin');
  if (r.reason === 'no-accessibility') return t('away.needAccessibility');
  return t('away.failed');
}

const awayApi = () => /** @type {any} */ (window).agentOffice?.away || null;

/**
 * @param {{ el: (tag: string, props?: Record<string, any>, ...kids: any[]) => HTMLElement,
 *   t: (key: string, vars?: Record<string, any>) => string, variant: 'studio' | 'office' }} o
 * @returns {HTMLElement | null}
 */
export function awayRow({ el, t, variant }) {
  const api = awayApi();
  if (!api) return null;
  /** @type {{ on: boolean, pin: boolean, touchId: boolean }} */
  let st = { on: false, pin: false, touchId: false };
  const studio = variant === 'studio';
  const stateLine = el('div', { class: studio ? 'st-set-desc' : 'sb-hint' });
  const note = el('div', { class: studio ? 'st-set-desc' : 'sb-hint' });
  const msg = el('div', { class: studio ? 'st-set-desc' : 'sb-hint', role: 'status' });
  const enable = /** @type {HTMLButtonElement} */ (el('button', { class: studio ? 'st-set-btn primary' : 'sb-btn', type: 'button' }));
  const pin1 = /** @type {HTMLInputElement} */ (el('input', { type: 'password', inputmode: 'numeric', maxlength: '8', autocomplete: 'off', class: studio ? 'st-set-select' : 'sb-input' }));
  const pin2 = /** @type {HTMLInputElement} */ (el('input', { type: 'password', inputmode: 'numeric', maxlength: '8', autocomplete: 'off', class: studio ? 'st-set-select' : 'sb-input' }));
  const savePin = el('button', { class: studio ? 'st-set-btn' : 'sb-btn', type: 'button' });
  const removePin = el('button', { class: studio ? 'st-set-btn' : 'sb-btn', type: 'button' }, t('away.removePin'));

  function draw() {
    const can = st.pin;   // Away mode needs a saved PIN (Touch ID alone is not enough)
    stateLine.textContent = t(st.on ? 'away.stateOn' : 'away.stateOff');
    note.textContent = t(st.touchId ? 'away.touchIdYes' : 'away.touchIdNo') + (can ? '' : ' ' + t('away.needPin'));
    enable.textContent = t(st.on ? 'away.disableNow' : 'away.enableNow');
    enable.disabled = !st.on && !can;
    enable.title = enable.disabled ? t('away.needPin') : '';
    savePin.textContent = t(st.pin ? 'away.changePin' : 'away.setPin');
    pin1.placeholder = t('away.pinNew');
    pin2.placeholder = t('away.pinAgain');
    removePin.hidden = !st.pin;
  }
  async function refresh() {
    try { st = { ...st, ...(await api.state()) }; } catch { /* keep the last state */ }
    draw();
  }
  enable.addEventListener('click', async () => {
    msg.textContent = '';
    const r = await api.set(!st.on).catch(() => null);
    if (r && r.ok === false) msg.textContent = refusalText(t, r);
    await refresh();
  });
  savePin.addEventListener('click', async () => {
    const a = pin1.value;
    const b = pin2.value;
    pin1.value = '';
    pin2.value = '';
    if (!PIN_RE.test(a)) { msg.textContent = t('away.pinFormat'); return; }
    if (a !== b) { msg.textContent = t('away.pinMismatch'); return; }
    const r = await api.setPin(a).catch(() => null);
    msg.textContent = t(r && r.ok === false ? 'away.failed' : 'away.pinSaved');
    await refresh();
  });
  removePin.addEventListener('click', async () => {
    await api.setPin(null).catch(() => null);
    msg.textContent = t('away.pinRemoved');
    await refresh();
  });
  api.onState?.((/** @type {any} */ s) => { if (s && typeof s.on === 'boolean') st = { ...st, on: s.on }; draw(); });
  draw();
  refresh();
  const label = t('settings.label.away');
  const pinLine = el('div', { class: studio ? 'st-set-actions' : 'sb-row' }, pin1, pin2, savePin, removePin);
  // Stacked vertically so the narrow Settings dialog never cramps it: label, status, the on/off control, the Touch ID note, the PIN controls.
  if (studio) {
    return el('div', { class: 'st-set-block', 'data-key': 'away', style: 'display:flex;flex-direction:column;gap:6px' },
      el('div', { class: 'st-set-label' }, label), el('div', { class: 'st-set-desc' }, t('settings.desc.away')), stateLine, el('div', { class: 'st-set-actions' }, enable), note, pinLine, msg);
  }
  return el('div', { class: 'sb-botcolor', 'data-settings-section': 'away', title: t('settings.desc.away'), style: 'display:flex;flex-direction:column;align-items:stretch;gap:6px' },
    el('span', {}, label), stateLine, el('div', { class: 'sb-row' }, enable), note, pinLine, msg);
}

/**
 * The title bar button: a moon, filled while Away mode is on; a click toggles it.
 * @param {{ button: HTMLElement | null, t: (key: string, vars?: Record<string, any>) => string }} o
 */
export function mountAwayButton({ button, t }) {
  const api = awayApi();
  if (!button || !api) return null;
  button.replaceChildren(icon('moon', 15));
  let on = false;
  const paint = () => {
    button.hidden = false;
    button.classList.toggle('active', on);
    button.setAttribute('aria-checked', String(on));
    button.title = t(on ? 'away.buttonOn' : 'away.buttonOff');
    button.setAttribute('aria-label', button.title);
  };
  button.addEventListener('click', async () => {
    const r = await api.set(!on).catch(() => null);
    if (r && r.ok === false) button.title = refusalText(t, r);
    else if (r && typeof r.on === 'boolean') { on = r.on; paint(); }
  });
  api.onState?.((/** @type {any} */ s) => { if (s && typeof s.on === 'boolean') { on = s.on; paint(); } });
  api.state().then((/** @type {any} */ s) => { on = !!s?.on; paint(); }).catch(() => {});
  paint();
  return { paint };
}
