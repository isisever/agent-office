import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

// renderer files are ES modules in a CommonJS package: load the source as a module
const source = fs.readFileSync(new URL('../renderer/pending-full.js', import.meta.url), 'utf8');
const { createPendingFull } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

test('a pending pick is retried until the session takes it, then applied exactly once', async () => {
  const answers = ['busy', 'busy', 'ok'];
  let calls = 0;
  const p = createPendingFull(() => { calls += 1; return answers.shift(); });
  assert.strictEqual(await p.retry(), false);
  p.set();
  assert.strictEqual(await p.retry(), false);
  assert.ok(p.pending);
  await p.retry();
  assert.strictEqual(await p.retry(), true);
  await p.retry();
  assert.strictEqual(calls, 3);
  assert.ok(!p.pending);
});

test('one request is in flight at a time, and a cancel during it is kept', async () => {
  let calls = 0;
  let answer;
  const p = createPendingFull(() => { calls += 1; return new Promise((r) => { answer = r; }); });
  p.set();
  const first = p.retry();
  assert.strictEqual(await p.retry(), false);
  assert.strictEqual(calls, 1);
  p.cancel();
  answer('busy');
  await first;
  assert.ok(!p.pending);
  await p.retry();
  assert.strictEqual(calls, 1);
});

test('the chat retries on idle updates, and drops the pick on another mode or when the session ends', () => {
  const src = fs.readFileSync(new URL('../renderer/chat.js', import.meta.url), 'utf8');
  assert.ok(src.includes("if (key === 'mode' && !retry) pendingFull.cancel();"));
  assert.ok(src.includes('if (busyFull) pendingFull.set();'));
  assert.ok(src.includes('else if (gui && !gui.live.busy) pendingFull.retry()'));
  assert.ok(src.includes('if (was && !gui) pendingFull.cancel();'));
});
