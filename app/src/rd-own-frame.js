'use strict';
// Pure decision logic for remote clicks that land on the host's OWN Agent Office window frame (Windows only).
//
// Why: a mouse-down injected with SendInput on a native title bar or border makes Windows enter the non-client
// modal loop on the main thread, which waits for the mouse-up. The same main thread is the one that would inject
// that mouse-up, so the whole process (link, rd socket, input) freezes and the PC goes offline. So a remote left
// down on our own frame is held back ("pending"); on the matching up we either act directly (caption button
// zone: minimize / maximize / close) or inject down+up back to back so no modal loop can outlive the click.
// A remote drag of our own caption therefore does not drag the window; it degrades to a plain click.
//
// All coordinates here are screen pixels (the same space the injector uses), not DIPs.

const BUTTON_W = 46;      // one caption button, in DIPs (Windows 10/11 default)
const BUTTONS_ZONE = 140; // three buttons, in DIPs

/**
 * frames: [{ id, bounds:{x,y,width,height}, content:{x,y,width,height}, scale }] in screen pixels (visible windows only).
 * Returns the frame whose non-client area (bounds minus content) contains the point, or null.
 */
function findFrameHit(x, y, frames) {
  for (const f of frames || []) {
    const b = f.bounds, c = f.content;
    if (!b || !c) continue;
    if (x < b.x || y < b.y || x >= b.x + b.width || y >= b.y + b.height) continue;
    const inContent = x >= c.x && y >= c.y && x < c.x + c.width && y < c.y + c.height;
    if (!inContent) return f;
  }
  return null;
}

/** Caption button under the point (top-right zone of the frame), or null. Rightmost = close, then maximize, then minimize. */
function captionButtonAt(x, y, frame) {
  const b = frame.bounds, s = frame.scale > 0 ? frame.scale : 1;
  const captionBottom = b.y + Math.round(32 * s);   // the menu bar (if any) sits below this, outside the content area
  if (y < b.y || y >= captionBottom) return null;
  const fromRight = b.x + b.width - x;
  if (fromRight <= 0 || fromRight > BUTTONS_ZONE * s) return null;
  const idx = Math.floor(fromRight / (BUTTON_W * s));
  return idx === 0 ? 'close' : idx === 1 ? 'maximize' : idx === 2 ? 'minimize' : null;
}

/**
 * Left-button state machine. Feed it down/up events; it tells what to do.
 *   down -> { hold: false } (inject as usual) or { hold: true } (own frame: do not inject yet)
 *   up   -> { release: true } (nothing pending), or { release: false, action, id } with action
 *           'minimize' | 'maximize' | 'close' (act on the window) or 'click' (inject down+up back to back).
 */
function createFrameTracker() {
  let pending = null;
  return {
    down(x, y, frames) {
      const f = findFrameHit(x, y, frames);
      if (!f) { pending = null; return { hold: false, ownFrame: false }; }
      pending = { id: f.id, button: f.focused ? captionButtonAt(x, y, f) : null };   // unfocused: another window may be on top, never act directly
      return { hold: true, ownFrame: true, id: f.id, button: pending.button };
    },
    up(x, y, frames) {
      if (!pending) return { release: true, ownFrame: false };
      const p = pending; pending = null;
      const f = (frames || []).find((w) => w.id === p.id);
      const same = f && f.focused && p.button && captionButtonAt(x, y, f) === p.button;
      return { release: false, ownFrame: true, id: p.id, action: same ? p.button : 'click' };
    },
    hasPending: () => pending !== null,
    cancel() { pending = null; },
  };
}

module.exports = { BUTTON_W, BUTTONS_ZONE, findFrameHit, captionButtonAt, createFrameTracker };
