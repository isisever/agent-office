// Meetings capture host (fake window): node --test app/test/meetings-capture-host.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/meetings/store.js');
const { createCaptureHost, lockSession, isCapturePage } = require('../src/meetings/capture-host.js');
const ipcCapture = require('../src/meetings/ipc-capture.js');

const PAGE_URL = 'file:///app/renderer/meet-capture.html';

function fakes({ mic = 'ok', system = 'ok', micAccess = true } = {}) {
  const calls = [];
  const sessionHandlers = {};
  const wins = [];
  class FakeWindow {
    constructor(opts) {
      this.opts = opts; this.destroyed = false; wins.push(this);
      this.webContents = {
        on() {}, setWindowOpenHandler() {},
        executeJavaScript: async (code) => {
          calls.push(code);
          if (code === 'window.meetStart()') return { mic, system };
          return true;
        },
      };
    }
    async loadFile() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const session = { fromPartition: (p) => { sessionHandlers.partition = p; return {
    setPermissionRequestHandler: (f) => { sessionHandlers.request = f; },
    setPermissionCheckHandler: (f) => { sessionHandlers.check = f; },
    setDisplayMediaRequestHandler: (f, o) => { sessionHandlers.display = f; sessionHandlers.displayOpts = o; },
  }; } };
  const desktopCapturer = { getSources: async () => [{ id: 'screen:1' }] };
  const systemPreferences = { askForMediaAccess: async () => micAccess };
  const store = createStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-host-')), 'meetings'));
  let t = 1_000_000;
  const sent = [];
  const host = createCaptureHost({ BrowserWindow: FakeWindow, session, desktopCapturer, systemPreferences, store, send: (c, p) => sent.push([c, p]), now: () => t });
  return { host, store, calls, wins, sessionHandlers, sent, tick: (ms) => { t += ms; }, session, desktopCapturer };
}
const pcm = (ms) => Buffer.alloc(Math.round(ms * 32), 3);

test('start, pcm, stop: two aligned WAVs, state queued, state events', async () => {
  const f = fakes();
  const states = [];
  f.host.onState((s) => states.push(s));
  const r = await f.host.start({ title: 'T', prompt: 'P' });
  assert.equal(r.ok, true);
  assert.equal(f.wins[0].opts.webPreferences.partition, 'meet-capture');
  assert.equal(f.wins[0].opts.webPreferences.sandbox, true);
  assert.equal(f.wins[0].opts.webPreferences.autoplayPolicy, 'no-user-gesture-required');
  assert.equal(f.host.isBusy(), true);
  assert.equal(f.host.state().system, 'ok');
  f.host.onStartOffset({ ch: 'system', startOffsetMs: 500 });
  f.host.onPcm('mic', pcm(2000));
  f.host.onPcm('system', pcm(1000));
  f.tick(2000);
  const s = await f.host.stop();
  assert.deepEqual(s, { ok: true, id: r.id });
  assert.equal(f.host.isBusy(), false);
  const m = f.store.get(r.id);
  assert.deepEqual([m.state, m.channels, m.durationMs], ['queued', ['mic', 'system'], 2000]);
  const dir = f.store.dirOf(r.id);
  const mic = fs.readFileSync(path.join(dir, 'mic.wav'));
  const sys = fs.readFileSync(path.join(dir, 'system.wav'));
  assert.equal(mic.readUInt32LE(40), 64000);
  assert.equal(sys.readUInt32LE(40), 64000);   // 0.5 s pad + 1 s audio + 0.5 s tail pad
  assert.ok(sys.subarray(44, 44 + 16000).every((b) => b === 0));
  assert.ok(f.wins[0].destroyed);
  assert.ok(states.some((x) => x.recording) && states.at(-1).recording === false);
  assert.ok(f.calls.includes('window.meetStop()'));
});

test('start while recording or starting gives busy', async () => {
  const f = fakes();
  const first = f.host.start({});
  assert.deepEqual(await f.host.start({}), { ok: false, error: 'busy' });
  assert.equal((await first).ok, true);
  assert.deepEqual(await f.host.start({}), { ok: false, error: 'busy' });
  await f.host.stop();
  assert.equal((await f.host.start({})).ok, true);
});

test('system denied: mic-only meeting, system.wav removed, state says denied', async () => {
  const f = fakes({ system: 'denied' });
  const r = await f.host.start({});
  assert.equal(r.ok, true);
  assert.equal(f.host.state().system, 'denied');
  assert.deepEqual(f.host.state().channels, ['mic']);
  f.host.onPcm('mic', pcm(1000));
  f.host.onPcm('system', pcm(1000));   // ignored paths still safe
  await f.host.stop();
  assert.deepEqual(f.store.get(r.id).channels, ['mic']);
  assert.deepEqual(fs.readdirSync(f.store.dirOf(r.id)).sort(), ['meta.json', 'mic.wav']);
});

test('mic denied (TCC or page): no meeting is left behind', async () => {
  const a = fakes({ micAccess: false });
  assert.deepEqual(await a.host.start({}), { ok: false, error: 'mic-denied' });
  assert.deepEqual(a.store.list(), []);
  const b = fakes({ mic: 'denied' });
  assert.deepEqual(await b.host.start({}), { ok: false, error: 'mic-denied' });
  assert.deepEqual(b.store.list(), []);
  assert.equal(b.host.isBusy(), false);
  const c = fakes({ mic: 'error' });
  assert.deepEqual(await c.host.start({}), { ok: false, error: 'no-capture' });
  assert.equal(c.host.isBusy(), false);
});

test('pause drops audio, time paused is not counted; resume continues', async () => {
  const f = fakes();
  const r = await f.host.start({});
  f.host.onPcm('mic', pcm(1000));
  f.tick(1000);
  await f.host.pause();
  assert.equal(f.store.get(r.id).state, 'paused');
  f.host.onPcm('mic', pcm(1000));   // dropped
  f.tick(5000);
  assert.equal(f.host.state().elapsedMs, 1000);
  await f.host.resume();
  f.host.onPcm('mic', pcm(1000));
  f.tick(1000);
  await f.host.stop();
  const m = f.store.get(r.id);
  assert.equal(m.durationMs, 2000);
  assert.equal(m.pauses.length, 1);
  assert.equal(fs.readFileSync(path.join(f.store.dirOf(r.id), 'mic.wav')).readUInt32LE(40), 64000);
  assert.ok(f.calls.includes('window.meetPause(true)') && f.calls.includes('window.meetPause(false)'));
});

test('levels are forwarded only while watchLevels is on', async () => {
  const f = fakes();
  await f.host.start({});
  f.host.onLevel({ mic: -20, system: -30 });
  assert.equal(f.sent.filter(([c]) => c === 'meetings:level').length, 0);
  f.host.watchLevels(true);
  f.host.onLevel({ mic: -21, system: -31 });
  assert.deepEqual(f.sent.filter(([c]) => c === 'meetings:level').at(-1)[1], { mic: -21, system: -31 });
  await f.host.stop();
});

test('session lockdown: only media for the capture page; display handler uses loopback', async () => {
  const f = fakes();
  await f.host.start({});
  const h = f.sessionHandlers;
  assert.equal(h.partition, 'meet-capture');
  const ask = (perm, url) => { let out; h.request({ getURL: () => url }, perm, (v) => { out = v; }, { requestingUrl: url }); return out; };
  assert.equal(ask('media', PAGE_URL), true);
  assert.equal(ask('display-capture', PAGE_URL), true);
  for (const p of ['geolocation', 'notifications', 'clipboard-read', 'openExternal', 'midi']) assert.equal(ask(p, PAGE_URL), false, p);
  assert.equal(ask('media', 'https://evil.example/meet-capture.html'), false);
  assert.equal(ask('media', 'file:///tmp/other.html'), false);
  assert.equal(h.check({ getURL: () => PAGE_URL }, 'media', 'file:///', { requestingUrl: PAGE_URL }), true);
  assert.equal(h.check({ getURL: () => PAGE_URL }, 'geolocation', 'file:///', {}), false);
  assert.equal(h.check(null, 'media', 'https://x.example', {}), false);
  let picked;
  h.display({}, (r) => { picked = r; });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(picked, { video: { id: 'screen:1' }, audio: 'loopback' });
  assert.deepEqual(h.displayOpts, { useSystemPicker: false });
  assert.equal(isCapturePage(PAGE_URL), true);
  assert.equal(isCapturePage('file:///x/meet-capture.html.evil'), false);
  await f.host.stop();
  assert.equal(typeof lockSession, 'function');
});

test('meet-cap:* IPC accepts only the capture window webContents', async () => {
  ipcCapture._reset();
  const handlers = {};
  const ipcMain = { on: (c, fn) => { handlers[c] = fn; } };
  const wins = [];
  class W { constructor() { this.webContents = { on() {}, setWindowOpenHandler() {}, executeJavaScript: async (c) => (c === 'window.meetStart()' ? { mic: 'ok', system: 'ok' } : true) }; wins.push(this); }
    async loadFile() {} isDestroyed() { return false; } destroy() {} }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ipc-'));
  const host = ipcCapture.register({ ipcMain, BrowserWindow: W, session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDisplayMediaRequestHandler() {} }) }, desktopCapturer: {}, userDataDir });
  assert.deepEqual(Object.keys(handlers).sort(), ['meet-cap:level', 'meet-cap:pcm', 'meet-cap:startOffset', 'meet-cap:status']);
  assert.equal(ipcCapture.getHost(), host);
  const r = await host.start({});
  assert.equal(r.ok, true);
  handlers['meet-cap:pcm']({ sender: { id: 99 } }, 'mic', pcm(1000));   // someone else: ignored
  handlers['meet-cap:pcm']({ sender: null }, 'mic', pcm(1000));
  handlers['meet-cap:pcm']({ sender: wins[0].webContents }, 'mic', pcm(1000));
  handlers['meet-cap:status']({ sender: { id: 99 } }, { system: 'denied' });
  assert.equal(host.state().system, 'ok');
  handlers['meet-cap:status']({ sender: wins[0].webContents }, { system: 'silent' });
  assert.equal(host.state().system, 'silent');
  await host.stop();
  const mic = fs.readFileSync(path.join(userDataDir, 'meetings', r.id, 'mic.wav'));
  assert.equal(mic.readUInt32LE(40), 32000);
  handlers['meet-cap:pcm']({ sender: wins[0].webContents }, 'mic', pcm(1000));   // not recording: ignored
  ipcCapture._reset();
});

test('pause emits paused state events, a second pause and a resume without pause are no-ops', async () => {
  const f = fakes();
  await f.host.start({});
  assert.deepEqual(await f.host.resume(), { ok: false });
  const states = [];
  f.host.onState((s) => states.push(s));
  assert.equal((await f.host.pause()).ok, true);
  assert.equal(states.at(-1).paused, true);
  assert.deepEqual(await f.host.pause(), { ok: false });
  assert.equal(f.calls.filter((c) => c === 'window.meetPause(true)').length, 1);
  assert.equal((await f.host.resume()).ok, true);
  assert.equal(states.at(-1).paused, false);
  assert.equal(f.store.get(f.host.state().id).state, 'recording');
});

test('pause in mic-only mode (system denied) drops mic audio and keeps the timer', async () => {
  const f = fakes({ system: 'denied' });
  const r = await f.host.start({});
  assert.equal(f.host.state().system, 'denied');
  f.host.onPcm('mic', pcm(1000));
  f.tick(1000);
  await f.host.pause();
  f.host.onPcm('mic', pcm(1000));
  f.host.onPcm('system', pcm(1000));
  f.tick(3000);
  assert.equal(f.host.state().elapsedMs, 1000);
  await f.host.resume();
  f.host.onPcm('mic', pcm(500));
  f.tick(500);
  await f.host.stop();
  const m = f.store.get(r.id);
  assert.equal(m.durationMs, 1500);
  assert.deepEqual(m.channels, ['mic']);
  assert.equal(fs.readFileSync(path.join(f.store.dirOf(r.id), 'mic.wav')).readUInt32LE(40), 48000);
});

test('pause with system audio: both channels drop the paused span and stay aligned', async () => {
  const f = fakes();
  const r = await f.host.start({});
  f.host.onPcm('mic', pcm(1000)); f.host.onPcm('system', pcm(1000));
  f.tick(1000);
  await f.host.pause();
  f.host.onPcm('mic', pcm(1000)); f.host.onPcm('system', pcm(1000));
  f.tick(2000);
  await f.host.resume();
  f.host.onPcm('mic', pcm(1000)); f.host.onPcm('system', pcm(1000));
  f.tick(1000);
  await f.host.stop();
  const dir = f.store.dirOf(r.id);
  const size = (n) => fs.readFileSync(path.join(dir, n)).readUInt32LE(40);
  assert.equal(size('mic.wav'), 64000);
  assert.equal(size('system.wav'), 64000);
  assert.equal(f.store.get(r.id).durationMs, 2000);
});

test('stop while paused closes the open pause and does not count the paused span', async () => {
  const f = fakes();
  const r = await f.host.start({});
  f.host.onPcm('mic', pcm(1000));
  f.tick(1000);
  await f.host.pause();
  f.tick(4000);
  await f.host.stop();
  const m = f.store.get(r.id);
  assert.equal(m.durationMs, 1000);
  assert.equal(m.pauses.length, 1);
  assert.ok(m.pauses[0][1] >= m.pauses[0][0] && m.pauses[0][1] > 0);
  assert.equal(m.state, 'queued');
});

test('screen text loop is skipped while paused', async () => {
  const f = fakes();
  const r = await f.host.start({});
  const SO = require('../src/meetings/screen-ocr.js');
  let paused = false;
  const rec = SO.createRecorder({ dir: f.store.dirOf(r.id), intervalSec: 1, elapsedMs: () => 0, isPaused: () => paused, capture: async () => null, ocr: async () => '' });
  paused = true;
  assert.equal(await rec.tick?.(), false);
  rec.stop();
});
