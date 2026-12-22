// Clipboard writes from a terminal: Claude Code's OSC 52 and xterm's own mouse selection (copy on select).
/* global atob, TextDecoder */

/** Larger OSC 52 payloads are ignored (base64 characters). */
const OSC52_MAX = 2_000_000;

/** An OSC 52 write is accepted only this long after a key or mouse event in the terminal's pane. */
export const INPUT_WINDOW_MS = 5000;

/**
 * The text of an OSC 52 payload ("<targets>;<base64 of UTF-8>"), or null. Only the clipboard target ('c', or an
 * empty list) is honoured. A query ("?") is null on purpose: the terminal must not be able to read the clipboard.
 * @param {string} data
 */
export function osc52Text(data) {
  const sep = data.indexOf(';');
  const targets = data.slice(0, sep);
  const b64 = data.slice(sep + 1);
  if (sep < 0 || (targets && !targets.includes('c'))) return null;
  if (!b64 || b64.length > OSC52_MAX || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch { return null; }
}

/**
 * Wires both copy paths of one terminal. OSC 52 is written only while `active` (the pane is visible and focused),
 * shortly after the person's input in it, and not while old output is being replayed.
 * @param {any} term xterm.js Terminal
 * @param {{ el: any, win: any, write: (text: string) => void, active: () => boolean, now?: () => number }} io
 */
export function attachTerminalClipboard(term, { el, win, write, active, now = Date.now }) {
  let lastInput = -Infinity;
  let replaying = 0;
  const touch = () => { lastInput = now(); };
  for (const type of ['keydown', 'mousedown', 'mouseup']) el.addEventListener(type, touch, true);

  term.parser.registerOscHandler(52, (/** @type {string} */ data) => {
    const text = osc52Text(data);
    if (text && !replaying && now() - lastInput <= INPUT_WINDOW_MS && active()) write(text);
    return true;
  });

  // Copy on select: only a mouse gesture that changed the selection (not a plain click, not Select All).
  let changed = false;
  let dragging = false;
  term.onSelectionChange(() => { changed = true; });
  const disarm = () => {
    dragging = false;
    win.removeEventListener('mouseup', up);
  };
  const up = () => {
    disarm();
    touch(); // a drag may end outside the pane, or take longer than the input window
    if (changed && term.hasSelection()) write(term.getSelection());
  };
  // A mouseup that never arrived must not copy a later selection: a new press, a lost window or a move with no
  // button held all end the gesture.
  win.addEventListener('mousedown', disarm, true);
  win.addEventListener('blur', disarm);
  const move = (/** @type {{ buttons: number }} */ e) => { if (dragging && !(e.buttons & 1)) disarm(); };
  win.addEventListener('mousemove', move, true);
  // Capture phase: a double click selects the word inside xterm's own mousedown handler.
  el.addEventListener('mousedown', (/** @type {{ button: number }} */ e) => {
    if (e.button !== 0) return;
    changed = false;
    dragging = true;
    // On the window: runs after xterm's document listener has finished the selection.
    win.addEventListener('mouseup', up);
  }, true);

  return {
    /** Call before writing old output; pass the result as term.write's callback (parsing is asynchronous). */
    replay() {
      replaying++;
      return () => { replaying--; };
    },
    /** Removes the window listeners (the pane is closed). */
    dispose() {
      disarm();
      win.removeEventListener('mousedown', disarm, true);
      win.removeEventListener('blur', disarm);
      win.removeEventListener('mousemove', move, true);
    },
  };
}
