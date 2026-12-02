'use strict';
// v3.212 The seam between the remote desktop host and native input injection / clipboard sync. The injection side
// (branch feat/rd-input) replaces this module's exports; the host only ever calls these two functions.
//
// onInputEvent(evt): evt is an unpacked input event from rd-core.unpackInput, already rate limited:
//   { k: 'move', x, y }            x,y normalised 0..65535 over the shared display
//   { k: 'button', down, b }       b: 0 left, 1 middle, 2 right, 3 back, 4 forward
//   { k: 'wheel', dx, dy }
//   { k: 'key', down, mods, code } code = KeyboardEvent.code, mods bits: 1 shift, 2 ctrl, 4 alt, 8 meta (non-text keys and chords)
//   { k: 'text', text }            a printable character typed without ctrl/meta (layout independent, e.g. Turkish letters)
// onClipboard(text): UTF-8 text the controller copied (at most MAX_CLIP_BYTES).
// Both are called only while a session is live and the sealed allow switch is on.
/** @type {{ onInputEvent: (evt: any) => void, onClipboard: (text: string) => void }} */
let sink = { onInputEvent: () => {}, onClipboard: () => {} };
module.exports = {
  onInputEvent: (evt) => sink.onInputEvent(evt),
  onClipboard: (text) => sink.onClipboard(text),
  /** Tests / the injection module install themselves here. */
  setSink: (s) => { sink = { onInputEvent: s?.onInputEvent || (() => {}), onClipboard: s?.onClipboard || (() => {}) }; },
};
