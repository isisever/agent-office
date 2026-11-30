// Ctrl+A (Windows, Linux) / Cmd+A (macOS) selects all text in the focused text box (pure; tested in select-all.test.mjs).
// The terminal (xterm) keeps Ctrl+A: it is a shell key there (line start), and xterm's hidden helper textarea is skipped.

/**
 * Is this keydown the select-all shortcut? Cmd+A on macOS, Ctrl+A elsewhere; no other modifier (AltGr is Ctrl+Alt).
 * The letter comes from `code` off macOS, so other layouts (Turkish, Cyrillic) work with the key in A's place.
 * @param {{ key?: string, code?: string, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean }} ev
 * @param {boolean} isMac
 */
export function isSelectAllKey(ev, isMac) {
  if (ev.altKey || ev.shiftKey) return false;
  if (isMac) return Boolean(ev.metaKey && !ev.ctrlKey) && (ev.key || '').toLowerCase() === 'a';
  if (!ev.ctrlKey || ev.metaKey) return false;
  return ev.code ? ev.code === 'KeyA' : (ev.key || '').toLowerCase() === 'a';
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number', '']);

/**
 * What select-all does for this focused element: 'select' (input/textarea: call .select()), 'contents' (a
 * contenteditable: select its contents), or null (not a text box, or the terminal: leave the key alone).
 * @param {{ tagName?: string, type?: string, isContentEditable?: boolean, disabled?: boolean, classList?: { contains(c: string): boolean }, closest?: (s: string) => unknown } | null | undefined} el
 * @returns {'select' | 'contents' | null}
 */
export function selectAllAction(el) {
  if (!el) return null;
  if (el.classList?.contains('xterm-helper-textarea') || el.closest?.('.xterm')) return null;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return el.disabled ? null : 'select';
  if (tag === 'INPUT') return !el.disabled && TEXT_INPUT_TYPES.has((el.type || '').toLowerCase()) ? 'select' : null;
  return el.isContentEditable ? 'contents' : null;
}

/**
 * Terminal select all (Windows, Linux): Ctrl+Shift+A, as in Windows Terminal. Plain Ctrl+A is left to the shell
 * (line start); on macOS Cmd+A is the menu's own Select All and is unchanged.
 * @param {{ key?: string, code?: string, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean }} ev
 * @param {boolean} isMac
 */
export function isTerminalSelectAllKey(ev, isMac) {
  if (isMac || !ev.ctrlKey || !ev.shiftKey || ev.metaKey || ev.altKey) return false;
  return ev.code ? ev.code === 'KeyA' : (ev.key || '').toLowerCase() === 'a';
}
