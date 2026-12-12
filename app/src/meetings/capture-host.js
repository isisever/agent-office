'use strict';
// Meetings: the capture host (main process). Owns the hidden capture window (renderer/meet-capture.html), the two WAV
// writers (mic + system) and the recording state machine. Electron pieces are injected so the state machine is testable
// with a fake window (test/meetings-capture-host.test.cjs).
const path = require('node:path');
const wav = require('./wav.js');

const PARTITION = 'meet-capture';
const PAGE = 'meet-capture.html';
const CHANNELS = ['mic', 'system'];
const SILENT_DB = -70;          // system level below this for SILENT_AFTER_MS of recording = 'silent'
const SILENT_AFTER_MS = 15000;

/** Is `url` the capture page (the only page allowed to use media)? */
const isCapturePage = (/** @type {unknown} */ url) => typeof url === 'string' && /^file:\/\/.*\/meet-capture\.html(?:[?#].*)?$/.test(url);

/**
 * Lock the capture session: only media permissions for the capture page, nothing else.
 * @param {any} ses an Electron Session (or a fake)
 * @param {{ desktopCapturer: any }} deps
 */
function lockSession(ses, { desktopCapturer }) {
  const allowed = (/** @type {string} */ permission, /** @type {unknown} */ url) =>
    (permission === 'media' || permission === 'display-capture') && isCapturePage(url);
  ses.setPermissionRequestHandler((/** @type {any} */ wc, /** @type {string} */ permission, /** @type {(ok: boolean) => void} */ cb, /** @type {any} */ details) =>
    cb(allowed(permission, (details && details.requestingUrl) || (wc && wc.getURL && wc.getURL()))));
  ses.setPermissionCheckHandler((/** @type {any} */ wc, /** @type {string} */ permission, /** @type {unknown} */ origin, /** @type {any} */ details) =>
    allowed(permission, (details && details.requestingUrl) || (wc && wc.getURL && wc.getURL()) || origin));
  ses.setDisplayMediaRequestHandler((/** @type {any} */ _req, /** @type {(r: any) => void} */ cb) => {
    desktopCapturer.getSources({ types: ['screen'] })
      .then((/** @type {any[]} */ s) => (s && s[0] ? cb({ video: s[0], audio: 'loopback' }) : cb({})))
      .catch(() => cb({}));
  }, { useSystemPicker: false });
}

/**
 * @param {{ BrowserWindow: any, session: any, desktopCapturer: any, systemPreferences?: any, store: any,
 *           send?: (channel: string, payload: any) => void, pagePath?: string, preloadPath?: string, now?: () => number,
 *           platform?: string, ocrBinary?: string | null, ocr?: (file: string) => Promise<string>, capture?: () => Promise<any> }} deps
 */
function createCaptureHost(deps) {
  const { BrowserWindow, session, desktopCapturer, systemPreferences, store } = deps;
  const SO = require('./screen-ocr.js');
  const send = deps.send || (() => {});
  const now = deps.now || Date.now;
  const rendererDir = path.join(__dirname, '..', '..', 'renderer');
  const pagePath = deps.pagePath || path.join(rendererDir, PAGE);
  const preloadPath = deps.preloadPath || path.join(rendererDir, 'meet-capture-preload.js');

  /** @type {null | { id: string, win: any, writers: Record<string, any>, started: boolean, startedAt: number, paused: boolean,
   *   pauseAt: number, pauses: [number, number][], pausedMs: number, system: string, levels: { mic: number, system: number },
   *   systemMax: number, timer: any, failed: boolean, screen?: any }} */
  let rec = null;
  let starting = false;
  let watching = false;
  /** @type {Set<(s: any) => void>} */
  const listeners = new Set();

  const elapsedMs = () => (!rec ? 0 : Math.max(0, (rec.paused ? rec.pauseAt : now()) - rec.startedAt - rec.pausedMs));
  const activeChannels = () => (rec && rec.system === 'ok' ? ['mic', 'system'] : ['mic']);

  function state() {
    return rec
      ? { recording: true, id: rec.id, elapsedMs: elapsedMs(), paused: rec.paused, system: rec.system, channels: activeChannels(), screen: !!rec.screen }
      : { recording: false, id: null, elapsedMs: 0, paused: false, system: 'off', channels: [], screen: false };
  }
  const emit = () => {
    const s = state();
    for (const l of listeners) { try { l(s); } catch { /* a listener must not break capture */ } }
    send('meetings:state', s);
  };
  const isBusy = () => starting || !!rec;
  /** @param {(s: any) => void} cb @returns {() => void} unsubscribe */
  const onState = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };

  function createWindow() {
    const win = new BrowserWindow({
      show: false, width: 200, height: 100,
      webPreferences: { partition: PARTITION, preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (/** @type {any} */ e) => e.preventDefault());
    return win;
  }

  const destroyWindow = (/** @type {any} */ win) => { try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* gone already */ } };

  /** Abort a meeting that cannot continue: close writers, keep what was written, mark failed. */
  /**
   * Starts the screen-text loop for this recording (macOS, enabled in settings). Never blocks or fails the recording:
   * without Screen Recording permission or the OCR helper the meeting records audio only and meta.screenText says why.
   */
  function startScreenText(/** @type {any} */ r, /** @type {string} */ dir, /** @type {any} */ opt) {
    if (!opt || !opt.enabled || (deps.platform || process.platform) !== 'darwin') return;
    // the setting may have been switched off while start() was awaiting the mic/capture setup
    if (typeof opt.stillEnabled === 'function' && !opt.stillEnabled()) { store.update(r.id, { screenText: 'off' }); return; }
    try {
      const status = systemPreferences && systemPreferences.getMediaAccessStatus ? systemPreferences.getMediaAccessStatus('screen') : 'granted';
      if (status !== 'granted') { store.update(r.id, { screenText: 'denied' }); return; }
      const bin = deps.ocrBinary === undefined ? SO.helperPath() : deps.ocrBinary;
      if (!bin && !deps.ocr) { store.update(r.id, { screenText: 'unavailable' }); return; }
      r.screen = SO.createRecorder({
        dir, intervalSec: opt.intervalSec, elapsedMs, isPaused: () => !!r.paused,
        capture: deps.capture || SO.electronCapture(desktopCapturer), ocr: deps.ocr || SO.helperOcr(bin),
      });
      r.screen.start();
      r.screenOpt = opt;
      store.update(r.id, { screenText: 'on' });
    } catch { /* screen text is optional */ }
  }

  /** Stops the screen-text loop of the current recording at once (the recorder bar switch, or the setting turned off). */
  function stopScreen(/** @type {any} */ r) {
    if (!r || !r.screen) return false;
    r.screen.stop();
    r.screen = null;
    SO.killHelpers();
    store.update(r.id, { screenText: 'off' });
    return true;
  }
  /** Called on app quit: no loop and no helper process may outlive the app. */
  function shutdownScreen() { if (rec && rec.screen) { rec.screen.stop(); rec.screen = null; } SO.killHelpers(); }
  /** Applies a settings change while recording: turning screen text off stops capture now. */
  function screenOff() { const done = stopScreen(rec); if (done) emit(); return { ok: done }; }

  function fail(/** @type {string} */ error) {
    const r = rec;
    if (!r || r.failed) return;
    r.failed = true;
    clearInterval(r.timer);
    stopScreen(r);
    for (const w of Object.values(r.writers)) { try { w.finalize(); } catch { /* ignore */ } }
    destroyWindow(r.win);
    store.update(r.id, { state: 'failed', error, endedAt: now(), durationMs: elapsedMs() });
    rec = null;
    emit();
  }

  /** @param {{ title?: string, prompt?: string, lang?: string, screen?: { enabled?: boolean, intervalSec?: number, stillEnabled?: () => boolean } }} [opts] */
  async function start(opts = {}) {
    if (isBusy()) return { ok: false, error: 'busy' };
    starting = true;
    try {
      if (systemPreferences && systemPreferences.askForMediaAccess) {
        let granted = false;
        try { granted = await systemPreferences.askForMediaAccess('microphone'); } catch { granted = false; }
        if (!granted) return { ok: false, error: 'mic-denied' };
      }
      const meta = store.create({ title: opts.title, prompt: opts.prompt, lang: opts.lang, source: 'mac', channels: ['mic', 'system'] });
      const dir = store.dirOf(meta.id);
      const t0 = now();
      const writers = { mic: wav.createWriter(path.join(dir, 'mic.wav')), system: wav.createWriter(path.join(dir, 'system.wav')) };
      const abort = (/** @type {any} */ win) => {
        for (const w of Object.values(writers)) { try { w.finalize(); } catch { /* ignore */ } }
        destroyWindow(win);
        try { store.remove(meta.id); } catch { /* ignore */ }
        rec = null;
      };
      let win;
      try {
        lockSession(session.fromPartition(PARTITION), { desktopCapturer });
        win = createWindow();
        rec = { id: meta.id, win, writers, started: false, startedAt: t0, paused: false, pauseAt: 0, pauses: [], pausedMs: 0, system: 'off', levels: { mic: -120, system: -120 }, systemMax: -120, timer: null, failed: false };
        await win.loadFile(pagePath);
        win.webContents.on('render-process-gone', () => fail('capture-crashed'));
        const res = await win.webContents.executeJavaScript('window.meetStart()', true);
        if (!res || res.mic !== 'ok') { abort(win); return { ok: false, error: res && res.mic === 'denied' ? 'mic-denied' : 'no-capture' }; }
        rec.system = res.system === 'ok' ? 'ok' : 'denied';
      } catch {
        abort(win);
        return { ok: false, error: 'no-capture' };
      }
      rec.started = true;
      rec.startedAt = now();
      const r = rec;
      r.timer = setInterval(() => {
        if (rec !== r) return;
        if (r.system === 'ok' && !r.paused && elapsedMs() > SILENT_AFTER_MS && r.systemMax < SILENT_DB) { r.system = 'silent'; }
        emit();
      }, 1000);
      if (r.timer.unref) r.timer.unref();
      if (r.system === 'denied') store.update(meta.id, { channels: ['mic'] });
      startScreenText(r, dir, opts.screen);
      emit();
      return { ok: true, id: meta.id };
    } finally { starting = false; }
  }

  async function stop() {
    const r = rec;
    if (!r || !r.started) return { ok: false, error: 'not-recording' };   // a stop while start() still awaits must not tear the recording down
    if (r.paused) { r.pausedMs += now() - r.pauseAt; r.pauses[r.pauses.length - 1][1] = now(); r.paused = false; }
    const endedAt = now();
    const durationMs = elapsedMs();
    clearInterval(r.timer);
    if (r.screen) { r.screen.stop(); r.screen = null; SO.killHelpers(); }
    try { await r.win.webContents.executeJavaScript('window.meetStop()', true); } catch { /* the page is gone: keep what we have */ }
    // equal lengths, so the two files stay aligned for the transcript merge
    const micMs = r.writers.mic.durationMs;
    const sysMs = r.writers.system.durationMs;
    const hasSystem = r.system === 'ok' || r.system === 'silent';
    if (hasSystem) {
      const top = Math.max(micMs, sysMs);
      try { r.writers.mic.appendSilence(top - micMs); r.writers.system.appendSilence(top - sysMs); } catch { /* disk full: keep what exists */ }
    }
    for (const w of Object.values(r.writers)) { try { w.finalize(); } catch { /* ignore */ } }
    destroyWindow(r.win);
    if (!hasSystem) { try { require('node:fs').rmSync(path.join(store.dirOf(r.id), 'system.wav'), { force: true }); } catch { /* ignore */ } }
    const patch = { state: 'queued', endedAt, durationMs: Math.max(durationMs, 0), channels: hasSystem ? ['mic', 'system'] : ['mic'], pauses: r.pauses };
    store.update(r.id, patch);
    rec = null;
    emit();
    return { ok: true, id: r.id };
  }

  async function pause() {
    const r = rec;
    if (!r || !r.started || r.paused) return { ok: false };
    r.paused = true; r.pauseAt = now(); r.pauses.push([r.pauseAt, 0]);
    try { await r.win.webContents.executeJavaScript('window.meetPause(true)', true); } catch { /* ignore */ }
    store.update(r.id, { state: 'paused' });
    emit();
    return { ok: true };
  }

  async function resume() {
    const r = rec;
    if (!r || !r.paused) return { ok: false };
    const t = now();
    r.pausedMs += t - r.pauseAt; r.pauses[r.pauses.length - 1][1] = t; r.paused = false;
    try { await r.win.webContents.executeJavaScript('window.meetPause(false)', true); } catch { /* ignore */ }
    store.update(r.id, { state: 'recording' });
    emit();
    return { ok: true };
  }

  // ---- handlers for the meet-cap:* channels (ipc-capture.js checks the sender first) ----
  /** @param {string} ch @param {Uint8Array | ArrayBuffer} buf */
  function onPcm(ch, buf) {
    const r = rec;
    if (!r || r.paused || !CHANNELS.includes(ch)) return;
    try { r.writers[ch].append(buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf); } catch { fail('write-failed'); }
  }
  /** @param {{ ch: string, startOffsetMs: number }} m */
  function onStartOffset(m) {
    const r = rec;
    if (!r || !m || !CHANNELS.includes(m.ch)) return;
    const ms = Number(m.startOffsetMs);
    if (!(ms > 0) || ms > 60000 || r.writers[m.ch].bytes > 0) return;
    try { r.writers[m.ch].appendSilence(ms); } catch { fail('write-failed'); }
  }
  /** @param {{ mic?: number, system?: number }} lv */
  function onLevel(lv) {
    const r = rec;
    if (!r || !lv) return;
    if (Number.isFinite(lv.mic)) r.levels.mic = /** @type {number} */ (lv.mic);
    if (Number.isFinite(lv.system)) { r.levels.system = /** @type {number} */ (lv.system); r.systemMax = Math.max(r.systemMax, r.levels.system); }
    if (watching) send('meetings:level', { mic: r.levels.mic, system: r.levels.system });
  }
  /** @param {{ system?: string }} st */
  function onStatus(st) {
    const r = rec;
    if (!r || !st || !['ok', 'denied', 'silent', 'off'].includes(String(st.system))) return;
    r.system = /** @type {string} */ (st.system);
    emit();
  }

  const captureWebContents = () => (rec && rec.win ? rec.win.webContents : null);
  const watchLevels = (/** @type {boolean} */ on) => { watching = !!on; };

  return { screenOff, shutdownScreen, start, stop, pause, resume, state, onState, isBusy, watchLevels, captureWebContents, onPcm, onStartOffset, onLevel, onStatus };
}

module.exports = { createCaptureHost, lockSession, isCapturePage, PARTITION };
