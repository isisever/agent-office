// Meetings view helpers and the frozen API usage: node --test app/test/meetings-view.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// renderer/*.js are browser modules (the app package is CommonJS), so the pure helpers are evaluated from the source text.
const view = readFileSync(new URL('../renderer/meetings.js', import.meta.url), 'utf8');
const pick = (name) => view.slice(view.indexOf(`const ${name} =`) > -1 ? view.indexOf(`const ${name} =`) : view.indexOf(`function ${name}(`)).split('\n/**')[0];
const pad2src = view.match(/const pad2 = .*/)[0];
const clockSrc = view.slice(view.indexOf('export function clock'), view.indexOf('/** Timer text'));
const lines = view.split('\n');
const timerSrc = lines.find((l) => l.startsWith('export const timer'));
const fillSrc = lines.find((l) => l.startsWith('export const meterFill'));
const { clock, timer, meterFill } = new Function(`${pad2src}\n${[clockSrc, timerSrc, fillSrc].join('\n').replaceAll('export ', '')}\nreturn { clock, timer, meterFill };`)();
void pick;

test('clock and timer formats', () => {
  assert.equal(clock(751), '12:31');
  assert.equal(clock(3723), '1:02:03');
  assert.equal(timer(751000), '00:12:31');
  assert.equal(clock(-5), '00:00');
});

test('meterFill maps -60..0 dBFS to 0..1', () => {
  assert.equal(meterFill(-60), 0);
  assert.equal(meterFill(0), 1);
  assert.equal(meterFill(-30), 0.5);
  assert.equal(meterFill(-90), 0);
  assert.equal(meterFill(NaN), 0);
});

test('the view only calls the frozen meetings API and renders text as text', () => {
  const src = readFileSync(new URL('../renderer/meetings.js', import.meta.url), 'utf8');
  const allowed = new Set(['list', 'get', 'start', 'stop', 'screenOff', 'pause', 'resume', 'rename', 'setSpeakers', 'setSpeakerNames', 'setExcludedSpeakers', 'setSegmentSpeaker', 'mergeSpeakers', 'rediarize', 'remove', 'exportMd', 'ask', 'sendItem', 'reanalyze', 'retranscribe', 'reveal', 'audioUrl', 'watchLevels', 'model', 'settings', 'setSettings', 'onChange', 'onLevel', 'onState']);
  for (const m of src.matchAll(/\bapi\??\.(\w+)/g)) assert.ok(allowed.has(m[1]), `unknown api.${m[1]}`);
  assert.ok(!/innerHTML/.test(src));
});

test('ownerLabel maps the default owner tokens to the current names and leaves real names alone', () => {
  const src = view.slice(view.indexOf('export function ownerLabel'), view.indexOf('const pad2 =')).replace('export ', '');
  const ownerLabel = new Function(`${src}\nreturn ownerLabel;`)();
  const names = { me: 'Ada', others: 'Team', phone: 'Phone', spk: (n) => `S${n}` };
  assert.equal(ownerLabel('Me', names), 'Ada');
  assert.equal(ownerLabel('Ben', names), 'Ada');
  assert.equal(ownerLabel('Others', names), 'Team');
  assert.equal(ownerLabel('Diğerleri', names), 'Team');
  assert.equal(ownerLabel('Speaker 1', names), 'S1');
  assert.equal(ownerLabel('Konuşmacı 2', names), 'S2');
  assert.equal(ownerLabel('Speaker', names), 'Phone');
  assert.equal(ownerLabel('Me 2', names), 'Me 2');
  assert.equal(ownerLabel('Zeynep', names), 'Zeynep');
});

test('the renderer treats stored English default speaker names as unset', () => {
  assert.match(view, /sp\.me === 'Me'\) delete sp\.me/);
});

// Regression: typing in the meeting detail (Ask, speaker rename, search) lost focus because every background
// meetings:state / meetings:changed event redrew the view with fresh inputs.
const focusSrc = view.slice(view.indexOf('/** Editable controls'), view.indexOf('/**', view.indexOf('export function restoreEditables')) > -1 && view.indexOf('/**', view.indexOf('export function restoreEditables')) < view.indexOf('export function mountMeetings') ? view.indexOf('/**', view.indexOf('export function restoreEditables')) : view.indexOf('export function mountMeetings'));
const { snapshotEditables, restoreEditables } = new Function(`${focusSrc.replaceAll('export ', '')}\nreturn { snapshotEditables, restoreEditables };`)();
const fakeInput = (id, aria, value = '') => {
  const n = { id, value, focused: false, sel: null, getAttribute: (k) => (k === 'aria-label' ? aria : null), tagName: 'INPUT', selectionStart: value.length, selectionEnd: value.length };
  n.focus = () => { n.focused = true; };
  n.setSelectionRange = (a, b) => { n.sel = [a, b]; };
  return n;
};
const fakeRoot = (nodes) => ({ querySelectorAll: () => nodes });

test('a redraw keeps the focused input, its typed value and caret', () => {
  const old = fakeInput('mt-ask', 'ask', 'test que');
  old.selectionStart = old.selectionEnd = 5;
  const snap = snapshotEditables(fakeRoot([old]), old);
  const fresh = fakeInput('mt-ask', 'ask', '');
  restoreEditables(fakeRoot([fresh]), snap);
  assert.equal(fresh.value, 'test que');
  assert.equal(fresh.focused, true);
  assert.deepEqual(fresh.sel, [5, 5]);
});

test('a redraw keeps unfocused half-typed text and does not focus anything else', () => {
  const a = fakeInput('', 'rename', 'Ayşe'); const b = fakeInput('mt-ask', 'ask', '');
  const snap = snapshotEditables(fakeRoot([a, b]), null);
  const a2 = fakeInput('', 'rename', ''); const b2 = fakeInput('mt-ask', 'ask', '');
  restoreEditables(fakeRoot([a2, b2]), snap);
  assert.equal(a2.value, 'Ayşe');
  assert.equal(a2.focused || b2.focused, false);
});

test('no focus snapshot when the focused element is outside the view', () => {
  const inView = fakeInput('mt-ask', 'ask', '');
  assert.deepEqual(snapshotEditables(fakeRoot([inView]), fakeInput('composer', 'chat', 'x')), []);
});

test('onState does not redraw the detail page when there is no timer element', () => {
  assert.match(view, /else if \(!sel\) render\(\); \}/);
});

test('recStateAction redraws the record bar when the pause state flips', () => {
  const src = view.slice(view.indexOf('export function recStateAction'), view.indexOf('/**\n * Before a redraw'));
  const recStateAction = new Function(`${src.replaceAll('export ', '')}\nreturn recStateAction;`)();
  assert.equal(recStateAction({ recording: false }, { recording: true }), 'render');
  assert.equal(recStateAction({ recording: true }, { recording: false }), 'render');
  assert.equal(recStateAction({ recording: true, paused: false }, { recording: true, paused: true }), 'render');
  assert.equal(recStateAction({ recording: true, paused: true }, { recording: true, paused: false }), 'render');
  assert.equal(recStateAction({ recording: true, screen: true }, { recording: true, screen: false }), 'render');
  assert.equal(recStateAction({ recording: true, elapsedMs: 1 }, { recording: true, elapsedMs: 2 }), 'timer');
  assert.equal(recStateAction({ recording: false }, { recording: false }), 'none');
  assert.equal(recStateAction(undefined, null), 'none');
});
