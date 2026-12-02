'use strict';
// v3.212 Remote desktop, controlling side (main process): connects the media stream, shows the viewer window and relays
// the window's input. openViewer() works on any rd-stream session, so the loopback self-test reuses it without a link.
const path = require('path');
const R = require('./rd-core');
const { auditLogger } = require('./rd-host');

const RENDERER = path.join(__dirname, '..', 'renderer');

/** @returns {Promise<{ close(): void, win: any }>} */
async function openViewer({ stream, electron, title, onClosed, hostOs, sync = true, clip = true }) {
  const { BrowserWindow, ipcMain } = electron;
  const win = new BrowserWindow({ width: 1280, height: 760, title, backgroundColor: '#000', webPreferences: { preload: path.join(RENDERER, 'rd-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
  const wid = win.webContents.id;
  let closed = false;
  const mine = (e) => e.sender.id === wid;
  let clipOn = clip !== false;
  const clipAvail = clip !== false;   // the viewer wished for it AND the host granted it; otherwise the watcher never exists
  let clipSync = null;
  const ensureSync = () => { if (!clipSync && sync && electron.clipboard) clipSync = require('./rd-session').createViewerSync({ clipboard: electron.clipboard, stream }); return clipSync; };
  if (clipOn) ensureSync();
  const map = hostOs ? (e) => require('./rd-session').mapShortcutEvent(e, process.platform, hostOs) : (e) => e;
  const onInput = (e, evt) => { if (mine(e)) { try { stream.send(R.FRAME.INPUT, R.packInput(map(evt))); } catch { /* malformed: dropped */ } } };
  const onKf = (e) => { if (mine(e)) stream.send(R.FRAME.KF_REQUEST, Buffer.alloc(0)); };
  const onClip = (e, text) => {
    if (!mine(e) || !clipOn) return;
    const b = Buffer.from(String(text || ''));
    if (b.length > R.MAX_CLIP_TEXT_BYTES) { console.warn(`rd clip: ${b.length} bytes skipped (max ${R.MAX_CLIP_TEXT_BYTES})`); return; }
    try { stream.send(R.FRAME.CLIP, b); } catch { /* stream gone: never throw out of an IPC handler */ }
  };
  const onClipEnabled = (e, on) => { if (!mine(e)) return; clipOn = on === true && clipAvail; if (clipOn) { const s = ensureSync(); s?.start?.(); } else clipSync?.stop(); };
  const onDisc = (e) => { if (mine(e)) close(); };
  ipcMain.on('rd:view-input', onInput); ipcMain.on('rd:view-kf', onKf); ipcMain.on('rd:view-clip', onClip); ipcMain.on('rd:view-clip-enabled', onClipEnabled); ipcMain.on('rd:view-disconnect', onDisc);
  stream.onFrame((f) => {
    if (closed || win.isDestroyed()) return;
    if (f.type === R.FRAME.CLIP) { if (clipOn && f.payload.length <= R.MAX_CLIP_TEXT_BYTES) { try { clipSync?.receive(Buffer.from(f.payload)); } catch { /* clipboard write failed: ignore */ } } else if (clipOn) console.warn(`rd clip: ${f.payload.length} bytes received, skipped`); return; }
    if (f.type === R.FRAME.VIDEO_CONFIG) win.webContents.send('rd:view-config', JSON.parse(Buffer.from(f.payload).toString()));
    else if (f.type === R.FRAME.VIDEO_CHUNK) { const p = Buffer.from(f.payload); win.webContents.send('rd:view-chunk', p[0] === 1, p.readDoubleBE(1), new Uint8Array(p.subarray(9))); }
  });
  stream.onClose?.(() => close());
  function close() {
    if (closed) return; closed = true; clipSync?.stop();
    for (const [c, fn] of [['rd:view-input', onInput], ['rd:view-kf', onKf], ['rd:view-clip', onClip], ['rd:view-clip-enabled', onClipEnabled], ['rd:view-disconnect', onDisc]]) ipcMain.removeListener(c, fn);
    try { stream.close(); } catch { /* gone */ }
    try { if (!win.isDestroyed()) win.destroy(); } catch { /* gone */ }
    onClosed?.();
  }
  win.on('closed', close);
  try { await win.loadFile(path.join(RENDERER, 'rd-viewer.html')); } catch (e) { close(); throw e; }   // do not leak the poller, IPC listeners, stream and window
  win.webContents.send('rd:view-ready', { clip: clipOn, clipAvail });
  return { close, win };
}

/** deps: { link, dht() , electron, userData, notify(msg) }. connect(pub, name) -> { ok, reason? } */
function createViewer(deps) {
  const { link, electron, userData } = deps;
  const audit = auditLogger(require('path').join(userData, 'link'));
  let live = null; let connecting = false;
  const finish = (reason) => { if (!live) return; const s = live; live = null; audit('end', { id: s.id, peer: s.peer, role: 'viewer', reason }); s.close(); };
  link.on('rd-end', ({ id, role, reason }) => { if (role === 'viewer' && live?.id === id) finish(reason); });
  async function connect(pub, name, view, opts = {}) {
    if (live || connecting) return { ok: false, reason: 'busy' };
    connecting = true;   // taken before the first await: two fast connects cannot both open a session
    try { return await open(pub, name, view, opts); } finally { connecting = false; }
  }
  async function open(pub, name, view, opts) {
    const wish = opts.clip !== false;
    const r = await link.rdOpen(pub, { want: { input: true, clip: wish, os: process.platform }, view });
    if (!r.ok) return r;
    const clip = wish && r.accept.clip !== false;
    try {
      const stream = await require('./rd-stream').connectStream({ dht: deps.dht(), keyPair: link.keyPair, server: r.accept.server, token: r.accept.token });
      const v = await openViewer({ stream, electron, title: name, hostOs: r.accept.os, clip, onClosed: () => { if (live?.id === r.id) { const id = r.id; live = null; audit('end', { id, peer: name, role: 'viewer', reason: 'user' }); link.rdEnd(id, 'user'); } } });
      live = { id: r.id, peer: name, close: v.close };
      audit('start', { id: r.id, peer: name, pub: String(pub).slice(0, 32), role: 'viewer' });
      return { ok: true };
    } catch { link.rdEnd(r.id, 'error'); return { ok: false, reason: 'error' }; }
  }
  return { connect, active: () => Boolean(live || connecting), end: () => { if (live) link.rdEnd(live.id, 'user'); } };
}
module.exports = { openViewer, createViewer };
