// Clipboard writes from a terminal: Claude Code's OSC 52 and xterm's own mouse selection (copy on select).
/* global atob, TextDecoder */

/** Larger OSC 52 payloads are ignored (base64 characters). */
const OSC52_MAX = 2_000_000;

/**
 * The text of an OSC 52 payload ("<targets>;<base64 of UTF-8>"), or null. A query ("?") is null on purpose:
 * whatever runs in the terminal must not be able to read the clipboard.
 * @param {string} data
 */
export function osc52Text(data) {
  const sep = data.indexOf(';');
  const b64 = data.slice(sep + 1);
  if (sep < 0 || !b64 || b64.length > OSC52_MAX || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch { return null; }
}

/**
 * Wires both copy paths of one terminal. `active` gates OSC 52: replayed history, hidden terminals and a
 * background window must not replace the clipboard.
 * @param {any} term xterm.js Terminal
 * @param {{ el: any, win: any, write: (text: string) => void, active: () => boolean }} io
 */
export function attachTerminalClipboard(term, { el, win, write, active }) {
  term.parser.registerOscHandler(52, (/** @type {string} */ data) => {
    const text = osc52Text(data);
    if (text && active()) write(text);
    return true;
  });

  // Copy on select: only a mouse gesture that changed the selection (not a plain click, not Select All).
  let changed = false;
  term.onSelectionChange(() => { changed = true; });
  const up = () => { if (changed && term.hasSelection()) write(term.getSelection()); };
  // Capture phase: a double click selects the word inside xterm's own mousedown handler.
  el.addEventListener('mousedown', (/** @type {{ button: number }} */ e) => {
    if (e.button !== 0) return;
    changed = false;
    // On the window: runs after xterm's document listener has finished the selection.
    win.addEventListener('mouseup', up, { once: true });
  }, true);
}
