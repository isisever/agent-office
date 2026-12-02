'use strict';
// v3.212 Viewer key filter (pure, no DOM): turns keyboard events into the rd input events the host injects.
//  - Printable characters without ctrl/meta travel as text (layout independent). AltGr also produces text.
//  - AltGr: browsers report a synthetic ControlLeft down right before AltGraph. ControlLeft is held back until the next
//    event; when AltGraph follows, the Control is dropped, so text is never typed with Ctrl held on the host.
//  - A plain Alt press is only a modifier: it is sent only when a non-modifier key follows. A lone Alt tap is dropped,
//    so it never opens the menu bar on the controlled machine.
(function (root) {
  const mods = (ev) => (ev.shiftKey ? 1 : 0) | (ev.ctrlKey ? 2 : 0) | (ev.altKey ? 4 : 0) | (ev.metaKey ? 8 : 0);
  const altGr = (ev) => ev.key === 'AltGraph' || Boolean(ev.ctrlKey && ev.altKey && ev.getModifierState && ev.getModifierState('AltGraph'));
  const isText = (ev) => ev.key.length === 1 && !ev.metaKey && (!ev.ctrlKey || altGr(ev));
  const HELD_BACK = new Set(['ControlLeft', 'AltLeft', 'AltRight']);

  /** send(evt) receives { k: 'key' | 'text', ... }. Returns { down, up, blur }. */
  function createKeyFilter(send) {
    const held = new Map();      // code -> mods, keys the host believes are down
    const pending = new Map();   // code -> mods, held-back modifier downs (not yet sent)
    const dropped = new Set();   // codes whose down was dropped: their up is dropped too
    const flush = () => { for (const [code, m] of pending) { held.set(code, m); send({ k: 'key', down: true, code, mods: m }); } pending.clear(); };
    return {
      down(ev) {
        if (ev.key === 'AltGraph') { if (pending.has('ControlLeft')) { pending.delete('ControlLeft'); dropped.add('ControlLeft'); } dropped.add(ev.code); return; }
        if (HELD_BACK.has(ev.code)) { if (!ev.repeat) pending.set(ev.code, mods(ev)); return; }
        if (isText(ev)) { for (const c of pending.keys()) dropped.add(c); pending.clear(); send({ k: 'text', text: ev.key }); return; }
        flush();
        held.set(ev.code, mods(ev)); send({ k: 'key', down: true, code: ev.code, mods: mods(ev) });
      },
      up(ev) {
        if (dropped.delete(ev.code)) return;
        if (pending.has(ev.code)) {   // a lone modifier tap: Ctrl is sent as a tap, Alt is dropped
          const m = pending.get(ev.code); pending.delete(ev.code);
          if (ev.code === 'ControlLeft') { send({ k: 'key', down: true, code: ev.code, mods: m }); send({ k: 'key', down: false, code: ev.code, mods: mods(ev) }); }
          return;
        }
        if (!held.has(ev.code)) { if (isText(ev)) return; }   // the text it typed was already sent
        held.delete(ev.code);
        send({ k: 'key', down: false, code: ev.code, mods: mods(ev) });
      },
      blur() { pending.clear(); dropped.clear(); for (const code of held.keys()) send({ k: 'key', down: false, code, mods: 0 }); held.clear(); },
    };
  }
  /* global module */
  if (typeof module !== 'undefined' && module.exports) module.exports = { createKeyFilter }; else root.rdKeys = { createKeyFilter };
})(typeof window !== 'undefined' ? window : globalThis);
