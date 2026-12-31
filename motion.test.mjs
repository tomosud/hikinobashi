import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Motion } from './motion.js'
import { celAt, celSlots, firstSpare, shapes, spares } from './optics.js'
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
test('a tool stays on the line of sight while it rises', () => {
  const m = new Motion(shapes), t = m.tools[0], x = t.x + .1, y = t.y + .05
  m.grabTool(0, x, y)
  // The eye looks down at an angle: each unit of height comes .9 closer.
  m.point(x, y, t.z, 0, .9, true)
  let far = 0
  for (let i = 0; i < 480; i++) {
    m.step()
    const c = Math.cos(t.angle), s = Math.sin(t.angle)
    far = Math.max(far, Math.hypot(t.x + c * .1 - s * .05 - x, t.y + s * .1 + c * .05 - y - .9 * t.z))
  }
  assert.ok(t.z > .3, String(t.z)); assert.ok(far < .012, String(far))
})
test('taking hold of a resized or turned tool does not move it', () => {
  for (const scale of [.4, 1, 3, 6]) {
    const m = new Motion(shapes), t = m.tools[0]
    m.resize(0, scale); m.rotate(0, .7); run(m, 2)
    const x = t.x, y = t.y
    m.grabTool(0, x + .13 * scale, y - .09 * scale); run(m, 1)
    assert.ok(Math.hypot(t.x - x, t.y - y) < .006, `${scale}: ${t.x - x} ${t.y - y}`)
  }
})
test('a tool let go beside the paper lies down under the pointer', () => {
  const m = new Motion(shapes), t = m.tools[2]
  m.grabTool(2, t.x, t.y); m.point(0, 0); run(m, 1)
  m.point(.95, .3, t.z, 0, .9); run(m, 1); m.release([.95, -.05]); run(m, 3)
  assert.ok(t.z < 1e-3 && Math.hypot(t.x - .95, t.y + .05) < .01, `${t.x} ${t.y} ${t.z}`)
})
test('a held tool is never perfectly still and moves less than a millimetre', () => {
  const m = new Motion(shapes)
  m.grabTool(0, -.86, -.2); m.point(0, 0); run(m, 2)
  let low = 1, high = -1
  for (let i = 0; i < 480; i++) { m.step(); low = Math.min(low, m.tools[0].x); high = Math.max(high, m.tools[0].x) }
  assert.ok(high - low > .0008 && high - low < .006, String(high - low))
})
test('a tool rises to just below the lens and comes down with it', () => {
  const m = new Motion(shapes), t = m.tools[0]
  m.setCeiling(1.6); m.grabTool(0, t.x, t.y); m.point(0, 0); run(m, 1)
  m.setHeight(0, 9); run(m, 2)
  assert.ok(Math.abs(t.z - 1.6) < 1e-3, String(t.z))
  m.setCeiling(1.1); run(m, 2)
  assert.ok(Math.abs(t.z - 1.1) < 1e-3, String(t.z))
})
test('a large card stays up while any part of it is over the paper', () => {
  const m = new Motion(shapes), t = m.tools[0]
  m.resize(0, 100); run(m, 2)
  assert.equal(t.scale > 5.99 && t.scale <= 6.001, true)
  assert.ok(t.z > .3, 'grown over the sheet it is held above it')
  m.grabTool(0, t.x, t.y); m.point(-1.2, 0); run(m, 2); m.release(); run(m, 2)
  assert.ok(t.z > .3 && Math.abs(t.x + 1.2) < .01, `${t.x} ${t.z}`)
  m.grabTool(0, t.x, t.y); m.point(-1.7, 0); run(m, 2); m.release(); run(m, 3)
  assert.ok(t.z < 1e-3, String(t.z))
})
test('a mask turns negative and soft by degrees, and goes back as it was', () => {
  const m = new Motion(shapes)
  m.tools[2].height = .3; m.invert(2, true); m.soften(2, .5); m.step(); m.step()
  const early = m.pose().tools[2]
  assert.ok(early.neg > 0 && early.neg < 1 && early.soft > 0 && early.soft < .5)
  for (let i = 0; i < 480; i++) m.step()
  const t = m.pose().tools[2]
  assert.ok(t.neg === 1 && Math.abs(t.soft - .5) < 1e-3 && t.spread > .99)
  m.putBack(2)
  for (let i = 0; i < 600; i++) m.step()
  const u = m.pose().tools[2]
  assert.ok(u.neg === 0 && u.soft < 1e-3 && u.spread === 0 && Math.abs(u.x - shapes[2].rest[0]) < 1e-3)
})
test('the cel curls and lies flat again by itself, and leaves the paper alone', () => {
  const m = new Motion(shapes), t = m.tools[celAt]
  m.grabEdge([1, 1], false, celAt); m.pull(.6); m.release(); run(m, 3)
  assert.ok(Math.abs(t.bend[3] - .6) < 1e-3, t.bend.join(' '))
  assert.ok(m.paper.bend.slice(0, 9).every(v => v === 0))
  assert.ok(Math.abs(m.pose().tools[celAt].bend[3] - .6) < 1e-3)
  m.grabEdge([0, .5], true, celAt); m.pull(.4); m.release(); run(m, 3)
  assert.ok(Math.abs(t.bend[8] - .4) < 1e-3)
  assert.deepEqual(t.bend.slice(9), [0, .5])
  m.flatten(celAt); run(m, 3)
  assert.ok(t.bend.slice(0, 9).every(v => v === 0) && m.still)
})
test('put back, the cel is flat again, and only it can curl', () => {
  const m = new Motion(shapes), t = m.tools[celAt], { x, y } = t
  m.grabEdge([0, 0], false, celAt); m.pull(.8); m.release(); run(m, 2)
  m.grabTool(celAt, t.x, t.y); m.point(0, 0); run(m, 1); m.release()
  m.putBack(celAt); run(m, 5)
  assert.ok(Math.hypot(t.x - x, t.y - y) < 1e-3 && t.bend.slice(0, 9).every(v => v === 0))
  m.tools.forEach((q, i) => assert.equal(!!q.bend, celSlots.includes(i)))
})
test('only one of each tool is out until more are asked for', () => {
  const m = new Motion(shapes)
  assert.deepEqual(m.out, [...Array(celAt + 1).keys()])
  assert.ok(m.pose().tools.every((t, i) => !!t === i <= celAt))
})
test('three of the same tool and more keep apart in size, height and negative', () => {
  const m = new Motion(shapes)
  m.setHeight(2, .4); m.resize(2, 1.5); m.invert(2, true); run(m, 2)
  const a = m.add(2), b = m.add(a), c = m.add(2)
  assert.deepEqual([a, b, c], [firstSpare, firstSpare + 1, firstSpare + 2])
  for (const i of [a, b, c]) { assert.equal(shapes[i].id, 'disc'); assert.equal(shapes[i].reach, shapes[2].reach) }
  run(m, 2)
  const p = m.pose().tools
  assert.ok(Math.abs(p[a].scale - 1.5) < 1e-3 && Math.abs(p[a].z - p[2].z) < 1e-3 && p[a].neg === 1)
  assert.ok(Math.hypot(p[a].x - p[2].x, p[a].y - p[2].y) > .05, 'it lies beside the first one')
  m.invert(b, false); m.setHeight(b, .2); run(m, 2)
  assert.ok(m.pose().tools[b].neg === 0 && m.pose().tools[a].neg === 1 && Math.abs(m.pose().tools[2].z - p[2].z) < 1e-3)
})
test('there is room for so many and no more, and what is taken away makes room', () => {
  const m = new Motion(shapes)
  const added = Array.from({ length: spares }, (_, i) => m.add(i % 6))
  assert.ok(added.every(i => i >= firstSpare) && new Set(added).size === spares)
  assert.equal(m.add(0), -1)
  assert.equal(m.add(celAt), celAt + 1); assert.equal(m.add(celAt + 1), celAt + 2); assert.equal(m.add(celAt), -1)
  m.remove(added[3])
  assert.equal(m.pose().tools[added[3]], null)
  assert.equal(m.add(7), added[3]); assert.equal(shapes[added[3]].id, 'gradient')
  m.remove(0); assert.ok(m.out.includes(0), 'the first of each stays')
  assert.equal(m.add(6), -1, 'there is one hand')
})
test('another cel starts with the curl of the first, then each curls by itself', () => {
  const m = new Motion(shapes)
  m.grabEdge([1, 1], false, celAt); m.pull(.6); m.release(); run(m, 3)
  const i = m.add(celAt)
  assert.ok(Math.abs(m.tools[i].bend[3] - .6) < 1e-3)
  m.flatten(celAt); run(m, 3)
  assert.ok(m.tools[celAt].bend[3] === 0 && Math.abs(m.tools[i].bend[3] - .6) < 1e-3)
})
