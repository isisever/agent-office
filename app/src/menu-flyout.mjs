// Pure helpers for context menus with submenus (flyouts). No DOM here: the renderer passes plain rectangles.

export const FLYOUT_GAP = 2;   // px between the parent menu and its flyout
export const FLYOUT_MARGIN = 4;   // px kept free at the window edge
export const HOVER_INTENT_MS = 150;   // delay before a hovered submenu item opens (and before another closes it)

/**
 * Where a submenu opens: to the right of its parent item, flipped to the left when it would overflow the window, and
 * shifted so it stays inside the window vertically. `item` is the parent row, `menu` the parent menu's rectangle.
 * @param {{ top: number, left: number, right: number }} item
 * @param {{ left: number, right: number }} menu
 * @param {{ width: number, height: number }} size the flyout's own size
 * @param {{ width: number, height: number }} view the window
 * @returns {{ left: number, top: number, side: 'right' | 'left' }}
 */
export function flyoutPosition(item, menu, size, view) {
  const rightLeft = menu.right + FLYOUT_GAP;
  const leftLeft = menu.left - FLYOUT_GAP - size.width;
  const fitsRight = rightLeft + size.width + FLYOUT_MARGIN <= view.width;
  const fitsLeft = leftLeft >= FLYOUT_MARGIN;
  const side = fitsRight || !fitsLeft ? 'right' : 'left';
  let left = side === 'right' ? rightLeft : leftLeft;
  left = Math.max(FLYOUT_MARGIN, Math.min(left, view.width - size.width - FLYOUT_MARGIN));
  const maxTop = view.height - size.height - FLYOUT_MARGIN;
  const top = Math.max(FLYOUT_MARGIN, Math.min(item.top - 4, maxTop));   // 4 = the menu's padding, so the first rows line up
  return { left, top, side };
}

/**
 * The next enabled index when arrowing through a menu, wrapping at both ends. -1 when nothing is enabled.
 * @param {boolean[]} enabled one flag per row
 * @param {number} from the current index (-1 for none)
 * @param {1 | -1} dir
 */
export function stepIndex(enabled, from, dir) {
  const n = enabled.length;
  if (!n || !enabled.some(Boolean)) return -1;
  let i = from < 0 && dir < 0 ? 0 : from;   // going backward from "none" starts at the last row
  for (let k = 0; k < n; k++) {
    i = (i + dir + n) % n;
    if (enabled[i]) return i;
  }
  return -1;
}
