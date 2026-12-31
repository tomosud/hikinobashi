import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Motion } from './motion.js'
import { shapes } from './optics.js'
const run = (m, seconds) => { for (let i = 0; i < seconds * 240; i++) m.step() }

test('the bench comes to rest and then costs nothing', () => {
  const m = new Motion(shapes)
  run(m, 3)
  assert.equal(m.still, true)
  assert.equal(m.pose(), m.pose())
})
test('a sheet pulled by its corner turns to trail the finger', () => {
  const m = new Motion(shapes)
  m.grabPaper(.45, .3)
  for (let i = 0; i < 480; i++) { m.point(.45, .3 - i / 480 * .4); m.step() }
  assert.ok(m.paper.angle < -.1, String(m.paper.angle))
  // The grabbed point stays under the finger.
  const c = Math.cos(m.paper.angle), n = Math.sin(m.paper.angle)
  assert.ok(Math.hypot(m.paper.x + c * .45 - n * .3 - m.held.fx, m.paper.y + n * .45 + c * .3 - m.held.fy) < 1e-9)
})
test('a sheet pulled through its centre does not turn', () => {
  const m = new Motion(shapes)
  m.grabPaper(0, 0)
  for (let i = 0; i < 240; i++) { m.point(i / 900, i / 1500); m.step() }
  assert.ok(Math.abs(m.paper.angle) < 1e-9)
})
test('a tool rises over the paper, keeps its height there, and lies down elsewhere', () => {
  const m = new Motion(shapes), t = m.tools[2]
  m.grabTool(2, t.x, t.y); run(m, .5)
  assert.ok(t.z > .02 && t.z < .06)
  m.point(.1, 0); run(m, 2); m.release(); run(m, 2)
  assert.ok(Math.abs(t.z - t.hover) < 1e-3)
  m.grabTool(2, t.x, t.y); m.point(.95, 0); run(m, 2); m.release(); run(m, 3)
  assert.equal(t.z < 1e-4, true)
})
test('a held tool is never perfectly still and moves less than a millimetre', () => {
  const m = new Motion(shapes)
  m.grabTool(0, -.86, -.2); m.point(0, 0); run(m, 2)
  let low = 1, high = -1
  for (let i = 0; i < 480; i++) { m.step(); low = Math.min(low, m.tools[0].x); high = Math.max(high, m.tools[0].x) }
  assert.ok(high - low > .0008 && high - low < .006, String(high - low))
})
