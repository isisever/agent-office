'use strict';
// v3.212 Remote desktop wiring for the app: owns the DHT, the tray item, the macOS permission checks and the IPC the
// renderer uses (rd:connect). main.js passes Electron, the localized T() and the link accessor; link-host calls attach(link).
const host = require('./rd-host');
const viewer = require('./rd-viewer');

/** deps: { electron, T(key, vars), userData, getLink() } */
function create(deps) {
  const { electron, T, userData } = deps;
  const { systemPreferences, Tray, Menu, nativeImage, dialog, shell, app, ipcMain } = electron;
  let dht = null;
  const getDht = () => (dht ||= new (require('hyperdht'))());
  let tray = null;
  const shown = new Set();
  const perms = () => process.platform === 'darwin'
    ? { screen: systemPreferences.getMediaAccessStatus('screen'), accessibility: systemPreferences.isTrustedAccessibilityClient(false) }
    : { screen: 'granted', accessibility: true };
  /** One-time macOS setup: say what to switch on, open that pane, offer a relaunch (the grant applies after a restart). */
  function openSetup(kind) {
    if (process.platform !== 'darwin' || shown.has(kind)) return;
    shown.add(kind);
    const pane = kind === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility';
    if (kind === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);   // shows the system prompt once
    dialog.showMessageBox({ type: 'info', message: T(`main.rd.setup.${kind}.title`), detail: `${T(`main.rd.setup.${kind}.body`)}\n\n${T('main.rd.setup.relaunch')}`,
      buttons: [T('main.rd.setup.open'), T('main.rd.setup.relaunchBtn'), T('main.rd.setup.later')], defaultId: 0, cancelId: 2 })
      .then((r) => { if (r.response === 0) shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`).catch(() => {}); else if (r.response === 1) { app.relaunch(); app.quit(); } })
      .catch(() => {});
  }
  function setTrayItem(label, onClick) {
    if (!label) { if (tray) { tray.destroy(); tray = null; } return; }
    const px = Buffer.alloc(16 * 16 * 4); for (let i = 0; i < 256; i++) { px[i * 4] = 0x1e; px[i * 4 + 1] = 0x26; px[i * 4 + 2] = 0xb3; px[i * 4 + 3] = 255; }   // BGRA red dot square
    tray ||= new Tray(nativeImage.createFromBitmap(px, { width: 16, height: 16 }));
    tray.setToolTip(label);
    tray.setContextMenu(Menu.buildFromTemplate([{ label, enabled: false }, { label: T('main.rd.disconnect'), click: onClick }]));
  }
  let hostApi = null; let viewerApi = null;
  function attach(link) {
    hostApi = host.createHost({ link, shareClipboard: (device) => link.devices?.find((d) => d.pub === device?.pub)?.shareClipboard !== false, dht: getDht, electron, userData, t: (k, v) => T(k.replace(/^rd\./, 'main.rd.'), v), setTrayItem, openSetup, perms });
    viewerApi = viewer.createViewer({ link, dht: getDht, electron, userData, T });
  }
  ipcMain.handle('rd:connect', async (_e, id, opts) => {
    const link = deps.getLink(); const dv = link?.devices?.find((d) => d.pub === String(id));
    if (!dv || !viewerApi) return { ok: false, reason: 'offline' };
    const disp = electron.screen.getPrimaryDisplay();
    return viewerApi.connect(dv.pub, dv.name, { w: disp.size.width, h: disp.size.height, dpr: disp.scaleFactor || 1 }, { clip: opts?.clip !== false });
  });
  ipcMain.handle('rd:disconnectAll', () => { hostApi?.end(); viewerApi?.end(); });
  return { attach, perms, openSetup, getDht, destroy: () => { try { dht?.destroy(); } catch { /* gone */ } } };
}
module.exports = { create };
