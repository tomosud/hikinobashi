import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enlarger, inBeam, outline, shapes } from './optics.js'

test('a larger burning card covers more paper without a wide opening', () => {
  const edge = scale => { let r = 0; while (outline(2, r / scale, 0, scale) > 0) r += 1e-4; return r }
  assert.ok(Math.abs(edge(1) - .03) < 2e-4)
  assert.ok(Math.abs(edge(.5) - .015) < 2e-4)
  assert.ok(Math.abs(edge(4) - .06) < 2e-4)
})
test('a tool is in the light only where the cone reaches it', () => {
  const lens = enlarger(84, .93, 0, 8), card = shapes[0]
  const at = (x, z, scale = 1) => inBeam({ x, y: 0, z, scale, angle: 0 }, card, lens, .93, 1.5)
  assert.equal(at(.55, 0), true)
  assert.equal(at(.55, lens.height * .8), false)
  assert.equal(at(.55, lens.height * .8, 4), true)
  assert.equal(at(0, lens.height - .11), true)
})
