import test from 'node:test'
import assert from 'node:assert/strict'
import { canvasMetrics, stripLayout } from '../src/studio-scene-layout.mjs'

test('canvasMetrics sizes the bitmap as css * dpr and is not stale when it matches', () => {
  const m = canvasMetrics(800, 122, 2, 1600, 244)
  assert.deepEqual([m.W, m.H, m.dpr, m.bw, m.bh, m.stale], [800, 122, 2, 1600, 244, false])
})

test('canvasMetrics flags a bitmap left over from another dpr or box as stale', () => {
  assert.equal(canvasMetrics(800, 122, 2, 800, 122).stale, true)
  assert.equal(canvasMetrics(800, 160, 2, 1600, 244).stale, true)
})

test('canvasMetrics guards bad input', () => {
  const m = canvasMetrics(NaN, -5, 0, 0, 0)
  assert.deepEqual([m.W, m.H, m.dpr, m.bw, m.bh, m.stale], [0, 0, 1, 0, 0, false])
  assert.equal(canvasMetrics(10, 10, 99, 0, 0).dpr, 4)
})

test('stripLayout scale stays within bounds for any strip height', () => {
  for (const h of [0, 60, 122, 160, 245, 900]) {
    const L = stripLayout(900, h, 3)
    assert.ok(L.scale >= 0.7 && L.scale <= 1.25)
    assert.ok(L.floorY <= h)
  }
})
