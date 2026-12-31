import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lookAt, lookFloats, warpHeight, warpSlope } from './surface.js'
import { Motion } from './motion.js'
import { shapes } from './optics.js'

test('the lens and the filters glide to where they are turned', () => {
  const m = new Motion(shapes)
  assert.equal(m.pose().aperture, 8)
  m.setOptics({ stop: 4, warm: .5, tint: -.25 })
  for (let i = 0; i < 24; i++) m.step()
  const p = m.pose()
  assert.ok(p.aperture > 9 && p.aperture < 16.01 && p.warm > .1 && p.warm < .5)
  for (let i = 0; i < 480; i++) m.step()
  const q = m.pose()
  assert.ok(Math.abs(q.aperture - 16) < 1e-3 && Math.abs(q.warm - .5) < 1e-3 && Math.abs(q.tint + .25) < 1e-3)
})
test('the slope used close to the paper is that of its curl', () => {
  for (const [x, y] of [[0, 0], [.4, .2], [-.3, .1]]) {
    const e = 1e-5, s = warpSlope(x, y)
    assert.ok(Math.abs((warpHeight(x + e, y) - warpHeight(x - e, y)) / 2 / e - s[0]) < 1e-6)
    assert.ok(Math.abs((warpHeight(x, y + e) - warpHeight(x, y - e)) / 2 / e - s[1]) < 1e-6)
  }
})
test('the magnifier keeps its place to a thousandth of a micrometre', () => {
  const l = lookAt({ x: .1234567891, y: -.2, eye: [0, 0, 4e-5], distance: 4e-5, aspect: 1.5 }).map(Math.fround)
  assert.equal(l.length, lookFloats)
  assert.ok(Math.abs(l[8] + l[10] - .6234567891 * 250000) < 1e-3 && Math.abs(l[9] + l[11] - (-.2 + .5 / 1.5) * 250000) < 1e-3)
})
