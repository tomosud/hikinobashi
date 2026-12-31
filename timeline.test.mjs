import { test } from 'node:test'
import assert from 'node:assert/strict'
import { between, Exposure, Joiner } from './timeline.js'

const tool = { x: 0, y: 0, z: .1, scale: 1, angle: 0 }
const s = { x: 0, y: 0, angle: 0, bend: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1], tools: [tool] }
test('a static exposure is one segment of the exact length', () => {
  const run = new Exposure(100, 6, s)
  for (let t = 116; t < 6200; t += 16) run.sample(t, s)
  const path = run.take()
  assert.equal(path.length, 1)
  assert.ok(Math.abs(path[0][2] - 6) < 1e-9)
})
test('paper and tools stop at the instant the timer ends', () => {
  const run = new Exposure(100, 1, s)
  const next = { ...s, x: .2, bend: [0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1], tools: [{ ...tool, x: .8, z: .3 }] }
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

const pose = (x, y = 0) => ({ x, y, angle: 0, zoom: 1, focus: 0, aperture: 8, color: true, format: '120', bend: Array(11).fill(0), tools: [] })
const track = (f, n = 60) => Array.from({ length: n }, (_, i) => [pose(...f(i / 60)), pose(...f((i + 1) / 60)), 1 / 60])
const joined = (steps, tolerance = 7e-5) => { const j = new Joiner(tolerance); return [...steps.flatMap(s => j.push(s)), ...j.flush()] }
test('an even movement is joined without losing time or travel', () => {
  const out = joined(track(t => [t * .1]))
  assert.ok(out.length <= 6, String(out.length))
  assert.ok(Math.abs(out.reduce((t, s) => t + s[2], 0) - 1) < 1e-9)
  out.forEach((s, i) => i && assert.equal(s[0].x, out[i - 1][1].x))
  assert.ok(Math.abs(out.at(-1)[1].x - .1) < 1e-9)
})
test('a joined movement stays within the tolerance of the real one', () => {
  const f = t => [.01 * Math.sin(t * 3), .007 * Math.cos(t * 3)], out = joined(track(f))
  assert.ok(out.length < 30, String(out.length))
  let time = 0
  for (const [a, b, s] of out) {
    for (let k = 0; k * 60 < s * 3600 + .5; k++) {
      const u = Math.min(1, k / 60 / s), [x, y] = f(time + u * s)
      assert.ok(Math.hypot(a.x + (b.x - a.x) * u - x, a.y + (b.y - a.y) * u - y) < 8e-5)
    }
    time += s
  }
})
test('a pause, a jump or a change of the lens is never joined over', () => {
  const still = [pose(0), pose(0), 1], other = { ...pose(0), aperture: 11 }
  assert.equal(joined([still, [other, other, 1]]).length, 2)
  assert.equal(joined([still, [pose(.1), pose(.1), 1]]).length, 2)
  assert.equal(joined([still, still]).length, 1)
})
test('tools which are not out stay so through the timeline', () => {
  const at = x => ({ ...pose(0), tools: [{ x, y: 0, z: .2, scale: 1, angle: 0 }, null] }), m = between(at(0), at(.2), .5)
  assert.ok(Math.abs(m.tools[0].x - .1) < 1e-6 && m.tools[1] === null)
})
test('a cel which curls while the lamp is on keeps every part of its way', () => {
  const flat = [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1], curl = v => ({ ...s, tools: [{ ...tool, bend: flat.map((k, i) => i === 3 ? v : k) }] })
  const mid = between(curl(0), curl(.8), .25)
  assert.ok(Math.abs(mid.tools[0].bend[3] - .2) < 1e-12)
  assert.deepEqual(mid.tools[0].bend.slice(9), [1, 1])
  // There and back is never joined to one still step.
  const way = [0, .1, .2, .1, 0].map(curl), j = new Joiner(7e-5), out = []
  for (let i = 0; i < 4; i++) out.push(...j.push([way[i], way[i + 1], .1]))
  out.push(...j.flush())
  assert.ok(out.length > 1 && Math.abs(out.reduce((t, q) => t + q[2], 0) - .4) < 1e-12)
  assert.ok(Math.max(...out.flatMap(q => [q[0], q[1]]).map(q => q.tools[0].bend[3])) > .199)
})
