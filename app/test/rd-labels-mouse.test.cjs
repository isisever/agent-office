'use strict';
// Remote desktop: every locale key used by the viewer/host/banner resolves in en and tr; mouse move coalescing; capture size cap.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPointerCoalescer, scheduleFrame } = require('../renderer/rd-pointer.js');
const { captureParams } = require('../src/rd-host.js');

const APP = path.join(__dirname, '..');
const locales = { en: require('../locales/en.json'), tr: require('../locales/tr.json') };
const dig = (o, key) => key.split('.').reduce((v, p) => (v && typeof v === 'object' ? v[p] : undefined), o);

test('viewer strings: every main.rd.viewer.* key used resolves to text in en and tr (nested, not dotted keys)', async () => {
  const src = fs.readFileSync(path.join(APP, 'src', 'rd-viewer.js'), 'utf8');
  const keys = new Set([...src.matchAll(/main\.rd\.viewer\.([A-Za-z]+)/g)].map((m) => m[1]));
  const list = src.match(/\[('connecting'[^\]]*)\]/)[1].match(/'(\w+)'/g).map((s) => s.slice(1, -1));
  for (const k of list) keys.add(k);
  for (const k of ['reasonCapture', 'reasonAuth', 'reasonIdle', 'reasonRevoked', 'reasonHostUser', 'reasonBusy', 'errorClosed']) keys.add(k);
  const { translator } = await import('../src/i18n.mjs');
  for (const lang of ['en', 'tr']) {
    const t = translator(locales[lang], locales.en, lang);
    for (const k of keys) {
      const full = `main.rd.viewer.${k}`;
      assert.equal(typeof dig(locales[lang], full), 'string', `${lang} lacks ${full}`);
      assert.notEqual(t(full), full, `${lang}: ${full} does not resolve through the translator`);
    }
  }
});

test('no dotted keys inside locale objects (the translator walks dotted paths)', () => {
  for (const [lang, j] of Object.entries(locales)) {
    const bad = [];
    const walk = (o, p) => { for (const [k, v] of Object.entries(o)) { if (k.includes('.')) bad.push(p + k); if (v && typeof v === 'object') walk(v, `${p}${k}.`); } };
    walk(j, '');
    assert.deepEqual(bad, [], `${lang} has dotted keys`);
  }
});

test('host banner and setup strings resolve (main.rd.*)', async () => {
  const { translator } = await import('../src/i18n.mjs');
  const src = fs.readFileSync(path.join(APP, 'src', 'rd-host.js'), 'utf8') + fs.readFileSync(path.join(APP, 'src', 'rd-app.js'), 'utf8');
  const keys = [...new Set([...src.matchAll(/t\('rd\.([\w.]+)'/g)].map((m) => `main.rd.${m[1]}`).concat([...src.matchAll(/'(main\.rd\.[\w.]+)'/g)].map((m) => m[1])))];
  assert.ok(keys.length > 0);
  for (const lang of ['en', 'tr']) { const t = translator(locales[lang], locales.en, lang); for (const k of keys) assert.notEqual(t(k), k, `${lang}: ${k}`); }
});

test('pointer coalescer: many moves in a frame send only the latest position', () => {
  const out = []; let frame = null;
  const c = createPointerCoalescer((e) => out.push(e), (fn) => { frame = fn; });
  for (let i = 0; i < 500; i++) c.move(i, i * 2);
  assert.equal(out.length, 0);
  frame();
  assert.deepEqual(out, [{ k: 'move', x: 499, y: 998 }]);
  c.move(1, 1); frame(); assert.equal(out.length, 2);
  assert.deepEqual(c.takeStats(), { moves: 501, sent: 2, other: 0 });
});

test('pointer coalescer: a button flushes the pending move first and a flushed frame sends nothing stale', () => {
  const out = []; let frame = null;
  const c = createPointerCoalescer((e) => out.push(e), (fn) => { frame = fn; });
  c.move(10, 20); c.event({ k: 'button', down: true, b: 0 });
  assert.deepEqual(out, [{ k: 'move', x: 10, y: 20 }, { k: 'button', down: true, b: 0 }]);
  frame(); assert.equal(out.length, 2);   // the scheduled flush finds nothing pending
});

test('capture params cap the stream width and keep the aspect ratio', () => {
  const p = captureParams(3440, 1440);
  assert.equal(p.maxWidth, 1920); assert.equal(p.maxHeight, 804);
  assert.ok(Math.abs(p.maxWidth / p.maxHeight - 3440 / 1440) < 0.01);
  assert.ok(p.bitrate >= 2e6 && p.bitrate <= 8e6);
  const small = captureParams(1280, 720); assert.equal(small.maxWidth, 1280); assert.equal(small.maxHeight, 720);
});

test('baseline H.264 level follows size x fps', () => {
  const { h264BaselineCodec } = require('../renderer/rd-pointer.js');
  assert.equal(h264BaselineCodec(1280, 720, 30), 'avc1.42E01F');
  assert.equal(h264BaselineCodec(1920, 1080, 30), 'avc1.42E028');
  assert.equal(h264BaselineCodec(1920, 804, 60), 'avc1.42E02A');
  assert.equal(h264BaselineCodec(1920, 1080, 60), 'avc1.42E02A');
});

test('viewer retries the keyframe request while waiting for one, and logs stats only when active', () => {
  const src = fs.readFileSync(path.join(APP, 'renderer', 'rd-viewer.js'), 'utf8');
  assert.match(src, /if \(needKey && !key\) \{ requestKeyframe\(\); return; \}/);
  assert.match(src, /if \(s\.moves \|\| s\.other \|\| dropped \|\| kfReqs \|\| chunksIn > 4\) rdLog\('stats'/);
  assert.match(src, /kfGate\.request\(\)/);   // the retry goes through the backed-off gate
});

test('scheduleFrame falls back to the timer when no animation frame comes (window in the background) and runs once', () => {
  let n = 0, timer = null, frame = null;
  scheduleFrame(() => n++, (f) => { frame = f; }, (f) => { timer = f; });
  timer(); assert.strictEqual(n, 1);
  frame(); assert.strictEqual(n, 1);
});

test('scheduleFrame: a frame that comes first wins, the timer is armed with fallbackMs and then does nothing', () => {
  let n = 0, timer = null, frame = null, ms = null;
  scheduleFrame(() => n++, (f) => { frame = f; }, (f, d) => { timer = f; ms = d; }, 40);
  assert.strictEqual(ms, 40);
  frame(); assert.strictEqual(n, 1);
  timer(); assert.strictEqual(n, 1);
});
