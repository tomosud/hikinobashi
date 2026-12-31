import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { addsDetail, layout, noiseCurve, unpack, weightCount } from './enlarge.js'

test('the weights fill the network exactly', async () => {
  const file = await readFile(new URL('./models/realesr-general-x4v3.bin', import.meta.url))
  assert.equal(file.length, weightCount * 2)
  // 1 213 296 parameters, and 576 zeros for the fourth channel of the input.
  assert.equal(weightCount, 1213296 + 576)
  const w = unpack(new Uint16Array(file.buffer, file.byteOffset, weightCount)), [first] = layout()
  assert.ok(w.every(Number.isFinite))
  for (let i = first.kernel * 4 + 12; i < first.bias * 4; i += 16) assert.equal(w[i], 0)
})
test('half floats are read back exactly', () => {
  assert.deepEqual([...unpack(new Uint16Array([0x3c00, 0xc000, 0x3800, 0, 1]))], [1, -2, .5, 0, 2 ** -24])
})
test('noise is measured in quiet blocks, not in detail', () => {
  const blocks = []
  for (let i = 0; i < 4000; i++) {
    const bright = (i % 4 + .5) / 8, noise = .001 * (1 + i % 4)
    blocks.push(noise + (i % 3 ? .2 : 0) * (i % 5 > 1), bright)
  }
  const curve = noiseCurve(new Float32Array(blocks))
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(curve[i] - .001 * (1 + i)) < 1e-6)
  // Brightnesses the photograph does not have take the nearest one.
  assert.ok(curve.slice(4).every(v => v === curve[3]))
})
test('detail is added to photographs with room for it, and only when asked', () => {
  assert.equal(addsDetail(1200, 800, true), true)
  assert.equal(addsDetail(1200, 800, false), false)
  assert.equal(addsDetail(4000, 3000, true), false)
})
