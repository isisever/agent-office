import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

// renderer files are ES modules in a CommonJS package: load the source as a module
const source = fs.readFileSync(new URL('../renderer/pending-full.js', import.meta.url), 'utf8');
const { createPendingFull } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

test('a pending Full access pick is applied once when the turn ends', async () => {
  let applied = 0;
  const p = createPendingFull(() => { applied += 1; });
  assert.strictEqual(await p.turnEnded(), false);
  p.set();
  assert.ok(p.pending);
  await p.turnEnded();
  await p.turnEnded();
  assert.strictEqual(applied, 1);
  p.set();
  p.cancel();
  await p.turnEnded();
  assert.strictEqual(applied, 1);
});

test('the chat keeps the pick while busy, clears it on another mode, and applies it at turn end', () => {
  const src = fs.readFileSync(new URL('../renderer/chat.js', import.meta.url), 'utf8');
  assert.ok(src.includes("if (key === 'mode') pendingFull.cancel();"));
  assert.ok(src.includes('if (busyFull) pendingFull.set();'));
  assert.ok(src.includes('pendingFull.turnEnded()'));
});
