// Loopback self-test of remote desktop: host and viewer on this Mac, no pairing needed.
//   cd app && npx electron scripts/rd-loopback.js            (shows the viewer window with this screen; Disconnect or Cmd-Q ends it)
//   cd app && AO_RD_SMOKE=1 npx electron scripts/rd-loopback.js   (headless check: waits for N decoded frames, prints PASS/FAIL, exits)
// Needs Screen Recording permission for the terminal/Electron on macOS. Input events are printed (stub injector).
'use strict';
const { app, BrowserWindow, desktopCapturer, ipcMain, screen } = require('electron');
const crypto = require('crypto');
const R = require('../src/rd-core');
const stub = require('../src/rd-input-stub');
const { hostStream, connectStream } = require('../src/rd-stream');
const { startCapture } = require('../src/rd-host');
const { openViewer } = require('../src/rd-viewer');

app.whenReady().then(async () => {
  const DHT = require('hyperdht'); const createTestnet = require('hyperdht/testnet');
  const testnet = await createTestnet(3);
  const dhtH = new DHT({ bootstrap: testnet.bootstrap }); const dhtV = new DHT({ bootstrap: testnet.bootstrap });
  const kp = DHT.keyPair(crypto.randomBytes(32));
  let events = 0;
  stub.setSink({ onInputEvent: (e) => { events++; if (events <= 5) console.log('input', JSON.stringify(e)); }, onClipboard: (t) => console.log('clipboard', t.length) });
  const electron = { BrowserWindow, desktopCapturer, ipcMain, screen };
  let cap;
  const hs = await hostStream({ dht: dhtH, controllerPub: kp.publicKey.toString('hex'), onSession: async (stream) => { cap = await startCapture({ stream, electron }); console.log('capture started'); } });
  const stream = await connectStream({ dht: dhtV, keyPair: kp, server: hs.server, token: hs.token });
  let frames = 0;
  stream.onFrame((f) => { if (f.type === R.FRAME.VIDEO_CHUNK) frames++; });
  const v = await openViewer({ stream, electron, title: 'Remote desktop loopback', onClosed: () => { console.log('viewer closed'); cap?.stop(); hs.close(); app.quit(); } });
  if (process.env.AO_RD_SMOKE) {
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (frames >= 30) { console.log(`PASS: ${frames} video chunks received`); clearInterval(timer); v.close(); setTimeout(() => process.exit(0), 300); }
      else if (Date.now() - t0 > 20000) { console.log(`FAIL: only ${frames} chunks (Screen Recording permission?)`); process.exit(1); }
    }, 250);
  }
});
