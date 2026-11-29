/* global window, document, setTimeout */
// Shared behaviour of the inline name inputs (project rename, group rename, new group, account name).
// Bug fixed: the input committed on every `blur`, so a window losing focus (another app coming to the front) or a
// sidebar redraw that replaced the input closed it and saved the half-typed text. Now a blur only commits when it
// is a real click elsewhere inside the window and the input is still the live one.

/**
 * What a (deferred) blur should do.
 * @param {{ finished: boolean, connected: boolean, windowFocused: boolean }} s
 * @returns {'ignore' | 'refocus' | 'commit'}
 */
export function blurAction(s) {
  if (s.finished || !s.connected) return 'ignore';   // already closed, or replaced by a redraw
  if (!s.windowFocused) return 'refocus';             // the window lost focus: keep the box, refocus on return
  return 'commit';
}

/**
 * Whether a finished input should commit its text. Empty (after trimming) or an Esc cancel means no commit.
 * @param {boolean} ok  Enter / click-away (true) vs Esc (false)
 * @param {string} value the already cleaned name
 */
export const shouldCommit = (ok, value) => Boolean(ok && value);

/**
 * Wires keyboard, blur and window-focus handling onto a name input.
 * @param {HTMLInputElement} input
 * @param {{ finish: (ok: boolean) => void, state?: { draft?: string, start?: number, end?: number }, win?: Window, doc?: Document }} o
 *   state: kept by the caller across sidebar redraws; the new input restores value, caret and focus from it.
 */
export function guardNameInput(input, o) {
  const win = o.win || window;
  const doc = o.doc || document;
  const st = o.state;
  let finished = false;
  const end = (/** @type {boolean} */ ok) => {
    if (finished) return;
    finished = true;
    restoreDrag();
    win.removeEventListener('focus', refocus);
    o.finish(ok);
  };
  // A draggable ancestor (project card head) turns a mouse drag inside the input into a card drag, so text cannot be
  // selected. Switch the ancestor's dragging off while the input is being edited and restore it when editing ends.
  /** @type {Array<[HTMLElement, string]>} */
  const suspended = [];
  const suspendDrag = () => {
    for (let n = input.parentElement; n; n = n.parentElement) {
      if (n.getAttribute('draggable') === 'true' && !suspended.some((x) => x[0] === n)) { suspended.push([n, 'true']); n.setAttribute('draggable', 'false'); }
    }
  };
  const restoreDrag = () => { for (const [n, v] of suspended.splice(0)) n.setAttribute('draggable', v); };
  input.addEventListener('mousedown', (e) => { e.stopPropagation(); suspendDrag(); });
  input.addEventListener('focus', suspendDrag);
  input.addEventListener('dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
  const refocus = () => { if (!finished && input.isConnected && doc.activeElement !== input) input.focus(); };
  const remember = () => { if (st) { st.draft = input.value; st.start = input.selectionStart ?? undefined; st.end = input.selectionEnd ?? undefined; } };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); end(true); } else if (e.key === 'Escape') { e.preventDefault(); end(false); }
  });
  input.addEventListener('input', remember);
  input.addEventListener('keyup', remember);
  input.addEventListener('blur', () => {
    // deferred: a redraw has replaced the input by then (not connected), and document.hasFocus() has settled
    setTimeout(() => {
      const a = blurAction({ finished, connected: input.isConnected, windowFocused: doc.hasFocus() });
      if (a === 'commit') end(true);
      else if (a === 'refocus') refocus();
    }, 0);
  });
  win.addEventListener('focus', refocus);
  setTimeout(() => {
    if (st?.draft !== undefined) {
      input.value = st.draft;
      input.focus();
      if (st.start != null) input.setSelectionRange(st.start, st.end ?? st.start);
    } else { input.focus(); input.select(); }
    remember();
  }, 0);
  return { cancel: () => end(false) };
}
