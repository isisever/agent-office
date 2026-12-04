'use strict';
// v3.212 Per-session glue between the remote desktop streams and the real input injector / clipboard sync.
//  - createHostInput: controlled side. Injects received input (rd-input + native addon) and mirrors the clipboard both ways.
//  - createViewerSync: controlling side. Receives the host clipboard and sends local clipboard changes.
//  - mapShortcutEvent: Cmd <-> Ctrl translation so copy/paste/select-all behave natively on the other OS.
const R = require('./rd-core');
const { createInjector } = require('./rd-input');
const { createClipSync } = require('./rd-clip');

const loadNative = () => { try { return require('../native/rd-input'); } catch { return null; } };

/**
 * Why input injection is (not) available on this machine. Fails soft: a missing addon never throws, remote desktop
 * still streams and shares the clipboard, only input is disabled with a clear reason.
 * @returns {{ native: any, reason: string|null }} reason: null | 'unsupported-platform' | 'missing-module'
 */
function nativeStatus({ platform = process.platform, arch = process.arch, load = loadNative } = {}) {
  if (platform !== 'darwin' && platform !== 'win32') return { native: null, reason: `unsupported-platform: no input injection on ${platform}` };
  const native = load();
  if (!native) return { native: null, reason: `missing-module: rd_input.node is not built for ${platform}-${arch}` };
  return { native, reason: null };
}

const MAC_TO_OTHER = { MetaLeft: 'ControlLeft', MetaRight: 'ControlRight' };
const OTHER_TO_MAC = { ControlLeft: 'MetaLeft', ControlRight: 'MetaRight' };
const CTRL = 2, META = 8;

/**
 * Translate the primary shortcut modifier between a macOS viewer and a non-macOS host (and back) so Cmd+C on a Mac
 * becomes Ctrl+C on Windows and vice versa. Pure: returns a new event, or the same one when nothing changes.
 * fromOs / toOs are process.platform values ('darwin', 'win32', 'linux'). Only key events carry modifiers.
 */
function mapShortcutEvent(evt, fromOs, toOs) {
  if (!evt || evt.k !== 'key' || (fromOs === 'darwin') === (toOs === 'darwin')) return evt;
  if (fromOs === 'darwin') {
    const code = MAC_TO_OTHER[evt.code] || evt.code;
    const mods = (evt.mods & META) ? ((evt.mods & ~META) | CTRL) : evt.mods;
    return { ...evt, code, mods };
  }
  const code = OTHER_TO_MAC[evt.code] || evt.code;
  const mods = (evt.mods & CTRL) ? ((evt.mods & ~CTRL) | META) : evt.mods;
  return { ...evt, code, mods };
}

/** Bounds of the captured (primary) display in the coordinate space the injector uses. */
function primaryBounds(electron) {
  const { screen } = electron;
  const b = screen.getPrimaryDisplay().bounds;
  const px = process.platform !== 'darwin' && screen.dipToScreenRect ? screen.dipToScreenRect(null, b) : b;
  return { x: px.x, y: px.y, w: px.width, h: px.height };
}

/** Windows: our visible BrowserWindows as screen-pixel frames, plus the direct window actions (see rd-own-frame.js). */
function ownFrameProvider(electron) {
  const { BrowserWindow, screen } = electron;
  const toPx = (r, win) => (screen.dipToScreenRect ? screen.dipToScreenRect(win, r) : r);
  return {
    frames() {
      const out = [];
      for (const w of BrowserWindow.getAllWindows()) {
        // Only a focused window counts as ours at the pointer: if another app's window were on top, a click there
        // would have focused it. (JS cannot see the global z-order; a native WindowFromPoint check would be exact.)
        if (w.isDestroyed() || !w.isVisible() || w.isMinimized() || !w.isFocused()) continue;
        const b = toPx(w.getBounds(), w), c = toPx(w.getContentBounds(), w);
        out.push({ id: w.id, bounds: b, content: c, scale: b.width > 0 ? b.width / Math.max(1, w.getBounds().width) : 1 });
      }
      return out;
    },
    act(id, action) {
      const w = BrowserWindow.fromId(id);
      if (!w || w.isDestroyed()) return;
      if (action === 'minimize') w.minimize();
      else if (action === 'maximize') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
      else if (action === 'close') w.close();
    },
  };
}

/**
 * Host side. Returns the sink rd-host's startCapture expects: { onInputEvent, onClipboard, stop }.
 * opts: electron, stream, allowInput/shareClip (default true; from the controller's want and the host setting), viewerOs (for the Cmd/Ctrl mapping; unknown = no mapping), native/clipboard (test seams).
 */
function createHostInput(opts) {
  const { electron, stream } = opts;
  const st = opts.native === undefined ? nativeStatus() : { native: opts.native, reason: opts.native ? null : 'missing-module: no native input module' };
  const native = st.native;
  if (!native && opts.allowInput !== false) console.warn(`rd input disabled: ${st.reason}`);
  const clipboard = opts.clipboard || electron.clipboard;
  const injector = native ? createInjector({ native, getDisplay: () => primaryBounds(electron), log: opts.log, ownFrame: process.platform === 'win32' ? (opts.ownFrame || ownFrameProvider(electron)) : null }) : null;
  const allowInput = opts.allowInput !== false;
  const shareClip = opts.shareClip !== false;
  const clipAllowed = opts.clipAllowed || (() => true);
  const clip = clipboard && shareClip ? createClipSync({ clipboard, onSkip: (n, max) => { console.warn(`rd clip: ${n} bytes skipped (max ${max})`); try { opts.onClipSkip?.(n, max); } catch { /* audit is best effort */ } }, sendText: (t) => { if (!clipAllowed()) return; try { stream.send(R.FRAME.CLIP, Buffer.from(t)); } catch { /* stream gone */ } } }) : null;
  clip?.start();
  return {
    onInputEvent: (e) => { if (!allowInput) return; injector?.handle(opts.viewerOs ? mapShortcutEvent(e, opts.viewerOs, process.platform) : e); },
    onClipboard: (text) => { if (clipAllowed()) clip?.receive(Buffer.from(text)); },
    stop: () => { clip?.stop(); injector?.releaseAll(); },
    available: Boolean(native),
    inputReason: st.reason,
  };
}

/** Viewer side: two-way text clipboard. Returns { receive(payload), stop() }. */
function createViewerSync({ clipboard, stream }) {
  if (!clipboard) return { receive: () => false, start: () => {}, stop: () => {} };
  const clip = createClipSync({ clipboard, onSkip: (n, max) => console.warn(`rd clip: ${n} bytes skipped (max ${max})`), sendText: (t) => { try { stream.send(R.FRAME.CLIP, Buffer.from(t)); } catch { /* stream gone */ } } });
  clip.start();
  return { receive: (p) => clip.receive(Buffer.from(p)), start: () => clip.start(), stop: () => clip.stop() };
}

module.exports = { ownFrameProvider, nativeStatus, createHostInput, createViewerSync, mapShortcutEvent, primaryBounds };
