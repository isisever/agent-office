// Studio's start composer keeps images pasted before the session exists and sends them with the first message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pastedImageFiles, imageVerdict, canStart, MAX_IMAGES } from '../src/start-images.mjs';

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

test('the start composer wires paste and passes the images to the first send', () => {
  const studio = readFileSync(new URL('../renderer/studio.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../renderer/app.js', import.meta.url), 'utf8');
  assert.match(studio, /startText\.addEventListener\('paste'/);
  assert.match(studio, /hooks\.startSession\(id, \{ \.\.\.plan, reuseN \}, text, images\)/);
  assert.match(app, /api\.chat\.send\(pty, text, images\?\.length \? images : undefined\)/);
});
