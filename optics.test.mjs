import { test } from 'node:test'
import assert from 'node:assert/strict'
import { celAt, celSlots, enlarger, extent, face, feather, inBeam, outline, shapeCel, shapes } from './optics.js'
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
test('the focus knob moves a thin lens', () => {
  const sharp = enlarger(36, .93, 0, 8), at = f => { const e = enlarger(36, .93, f, 4); return { ...e, blur: e.aperture * (1 - e.height * e.power) * 250 } }
  assert.ok(Math.abs(sharp.width - .93) < 1e-12 && Math.abs(sharp.height * sharp.power - 1) < 1e-12)
  // Rays traced through the lens: from a point of the negative, by its rim.
  for (const f of [-1, -.4, .1, .6, 1]) {
    const e = at(f), u = e.focal * (1 + 1 / e.magnification) + e.shift, x = 5, rim = e.aperture * 250, h = e.height * 250
    const slope = (rim - x) / u - rim / e.focal, middle = -x / u * h
    assert.ok(Math.abs(rim + slope * h - middle - e.blur) < 1e-9 && Math.abs(middle + x * e.width * 250 / 36) < 1e-9, String(f))
  }
  assert.ok(Math.abs(at(.05).blur) < .1 && at(-1).blur > 9 && at(1).blur < -6)
  assert.ok(at(1).width < .93 && at(-1).width > .93)
})
test('a negative is the card around the shape, and blocks all light around it', () => {
  const lens = enlarger(84, .93, 0, 8), disc = shapes[2]
  assert.ok(face(3, 0, 0, 1, false) < 0 && face(3, .08, 0, 1, false) > 0 && face(3, .08, 0, 1, true) < 0 && face(3, .2, 0, 1, true) > 0)
  assert.ok(face(2, 0, 0, 1, false) > 0 && face(2, 0, 0, 1, true) < 0 && face(2, .1, 0, 1, true) > 0)
  const far = { x: 3, y: 0, z: .1, scale: 1, angle: 0 }
  assert.equal(inBeam({ ...far, neg: 1, spread: 1 }, disc, lens, .93, 1.5), true)
  assert.equal(inBeam({ ...far, neg: 0, spread: 0 }, disc, lens, .93, 1.5), false)
  for (const s of shapes) assert.ok(feather(s.kind, 1, 2) === 2 * feather(s.kind, 1, 1) && feather(s.kind, 0, 1) === 0)
})
test('the cel takes the proportions of its picture, its longer side half the paper', () => {
  for (const aspect of [1.5, 1, .5, 3]) {
    shapeCel(aspect)
    const cel = shapes[celAt], [x0, y0, x1, y1] = cel.bounds
    assert.ok(Math.abs((x1 - x0) / (y1 - y0) - aspect) < 1e-9)
    assert.ok(Math.abs(Math.max(x1 - x0, y1 - y0) - .5) < 1e-9 && Math.abs(cel.width - (x1 - x0)) < 1e-9)
  }
  shapeCel()
  shapeCel(.5, celSlots[2])
  assert.ok(shapes[celSlots[2]].aspect === .5 && shapes[celAt].aspect === 1.5, 'each has its own')
  shapeCel(1.5, celSlots[2])
})
