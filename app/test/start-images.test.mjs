// Studio's start composer keeps images pasted before the session exists and sends them with the first message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pastedImageFiles, imageVerdict, canStart, createImageKeeper, MAX_IMAGES } from '../src/start-images.mjs';
import { deskSend } from '../src/studio-team.mjs';

test('pastedImageFiles keeps only image files', () => {
  const files = [{ type: 'image/png' }, { type: 'text/plain' }, { type: 'image/jpeg' }];
  assert.deepEqual(pastedImageFiles(files).map((f) => f.type), ['image/png', 'image/jpeg']);
  assert.deepEqual(pastedImageFiles(null), []);
});

test('imageVerdict enforces the type list and the cap of 5', () => {
  assert.equal(imageVerdict({ type: 'image/png' }, 0), 'add');
  assert.equal(imageVerdict({ type: 'image/tiff' }, 0), 'type');
  assert.equal(imageVerdict({ type: 'image/png' }, MAX_IMAGES), 'too-many');
});

test('canStart: text, images or both', () => {
  assert.equal(canStart('  ', 0), false);
  assert.equal(canStart('hi', 0), true);
  assert.equal(canStart('', 1), true);
});

const png = { type: 'image/png' };
const prep = async (f) => ({ type: f.type, data: 'AAAA' });

test('deskSend with images only sends them (no text) and forwards them to send', async () => {
  const images = [{ type: 'image/png', data: 'AAAA' }];
  const calls = [];
  const r = await deskSend({ pty: 'p1', text: '', images, send: async (...a) => { calls.push(a); return 'ok'; }, wait: async () => {} });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(calls, [['p1', '', images]]);
});

test('deskSend with neither text nor images is a no-op', async () => {
  const r = await deskSend({ pty: 'p1', text: '', send: async () => { throw new Error('must not send'); }, wait: async () => {} });
  assert.deepEqual(r, { ok: true });
});

test('session path: images pasted before the start are kept, awaited and handed over once', async () => {
  const keeper = createImageKeeper({ prepare: prep, isBusy: () => false });
  keeper.add([png, { type: 'text/plain' }]);
  await keeper.ready();
  assert.equal(keeper.items.length, 1);
  assert.equal(canStart('', keeper.items.length), true);
  keeper.clear();
  assert.equal(keeper.items.length, 0);
});

test('paste during a busy start is refused, so clearing after success drops nothing unsent', async () => {
  let busy = false;
  const notes = [];
  const keeper = createImageKeeper({ prepare: prep, isBusy: () => busy, onNote: (w) => notes.push(w) });
  keeper.add([png]);
  await keeper.ready();
  busy = true;
  keeper.add([png]);
  await keeper.ready();
  assert.equal(keeper.items.length, 1);
  assert.deepEqual(notes, ['busy']);
});

test('the keeper caps at 5 images', async () => {
  const keeper = createImageKeeper({ prepare: prep, isBusy: () => false });
  keeper.add(Array.from({ length: 7 }, () => png));
  await keeper.ready();
  assert.equal(keeper.items.length, 5);
});
