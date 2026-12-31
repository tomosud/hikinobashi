import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Exposure, between, testStrip } from './timeline.js'

const tool = { x: 0, y: 0, z: .1, scale: 1, angle: 0 }
const s = { x: 0, y: 0, angle: 0, bend: [1, 1, 0, 0], tools: [tool] }
test('a static exposure is one segment of the exact length', () => {
  const run = new Exposure(100, 6, s)
  for (let t = 116; t < 6200; t += 16) run.sample(t, s)
  const path = run.take()
  assert.equal(path.length, 1)
  assert.ok(Math.abs(path[0][2] - 6) < 1e-9)
})
test('paper and tools stop at the instant the timer ends', () => {
  const run = new Exposure(100, 1, s)
  const next = { ...s, x: .2, bend: [1, 1, 1, 0], tools: [{ ...tool, x: .8, z: .3 }] }
  run.sample(2100, next)
  const [[a, b, t]] = run.take()
  assert.equal(a, s)
  assert.ok(Math.abs(b.x - .1) < 1e-12 && Math.abs(b.bend[2] - .5) < 1e-12)
  assert.ok(Math.abs(b.tools[0].x - .4) < 1e-12 && Math.abs(b.tools[0].z - .2) < 1e-12)
  assert.equal(t, 1)
  run.sample(3000, s)
  assert.deepEqual(run.take(), [])
})
test('interpolation leaves its inputs untouched', () => {
  const next = { ...s, tools: [{ ...tool, x: 1 }] }
  between(s, next, .5)
  assert.equal(s.tools[0].x, 0)
})
test('five test bands preserve the selected time in the middle', () => {
  const path = testStrip(s, 6)
  const values = [.1, .3, .5, .7, .9].map(x => path.reduce((t, [a, , dt]) => t + (a.strip < x ? dt : 0), 0))
  assert.deepEqual(values, [2, 4, 6, 8, 10])
  assert.ok(path.every(([a]) => a.tools.length === 0))
})
