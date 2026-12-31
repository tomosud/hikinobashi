import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enlarger, extent, inBeam, outline, shapes } from './optics.js'
import { boundsOf, firstKind, part, plantDistance, plants, span } from './plants.js'

test('the hole of a burning card grows as fast as its scale, with a border around it', () => {
  const edge = scale => { let r = 0; while (outline(2, r / scale, 0, scale) > 0) r += 1e-4; return r }
  for (const scale of [.5, 1, 4, 12]) {
    assert.ok(Math.abs(edge(scale) - .03 * scale) < 2e-4)
    assert.ok(.17 * extent(2, scale) > .03 * scale + .069)
  }
  assert.equal(extent(2, .5), 1)
  assert.equal(extent(0, 4), 4)
})
test('in use, a burning card and a gradient are always in the light', () => {
  const lens = enlarger(84, .93, 0, 8), far = spread => ({ x: 3, y: 0, z: .1, scale: 1, angle: 0, spread })
  for (const shape of shapes) assert.equal(inBeam(far(1), shape, lens, .93, 1.5), !!shape.endless)
  for (const shape of shapes) assert.equal(inBeam(far(0), shape, lens, .93, 1.5), false)
})
test('plants are the same every time and lie within their bounds', () => {
  plants.forEach((p, i) => {
    const kind = firstKind + i, [x0, y0, x1, y1] = boundsOf(p)
    assert.ok(Math.max(-x0, -y0, x1, y1) < span / 2)
    let covered = 0
    for (let y = -.45; y < .45; y += .006) for (let x = -.45; x < .45; x += .006) if (plantDistance(kind, x, y) < 0) {
      covered++; assert.ok(x > x0 - .002 && x < x1 + .002 && y > y0 - .002 && y < y1 + .002)
    }
    assert.ok(covered > 50)
  })
})
test('a leaf measures the way to its tip and to its side', () => {
  const q = { a: [0, 0], b: [.1, 0], ra: .02, rb: 0, leaf: 1 }
  assert.ok(Math.abs(part(q, .05, 0) + .02) < 1e-9)
  assert.ok(Math.abs(part(q, .05, .05) - .03) < 1e-9)
  assert.ok(Math.abs(part(q, .13, 0) - .03) < 1e-9)
})
test('a tool is in the light only where the cone reaches it', () => {
  const lens = enlarger(84, .93, 0, 8), card = shapes[0]
  const at = (x, z, scale = 1) => inBeam({ x, y: 0, z, scale, angle: 0 }, card, lens, .93, 1.5)
  assert.equal(at(.55, 0), true)
  assert.equal(at(.55, lens.height * .8), false)
  assert.equal(at(.55, lens.height * .8, 4), true)
  assert.equal(at(0, lens.height - .11), true)
})
