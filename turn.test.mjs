import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { createPNG, turnPNG } from './png.js'
import { Sheet, trays } from './bath.js'
import { Motion } from './motion.js'
import { shapes, wedge } from './optics.js'
import { filmSpot } from './engine.js'
import { flatSheet } from './geometry.js'

async function pixels(blob) {
  const b = Buffer.from(await blob.arrayBuffer()), w = b.readUInt32BE(16), h = b.readUInt32BE(20), parts = []
  for (let at = 8; at < b.length; at += 12 + b.readUInt32BE(at)) if (b.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(b.subarray(at + 8, at + 8 + b.readUInt32BE(at)))
  const data = inflateSync(Buffer.concat(parts)), n = w * 6, out = []
  let above = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    const kind = data[y * (n + 1)], row = new Uint8Array(data.subarray(y * (n + 1) + 1, (y + 1) * (n + 1)))
    for (let i = 0; i < n; i++) {
      const a = i < 6 ? 0 : row[i - 6], u = above[i], c = i < 6 ? 0 : above[i - 6], p = a + u - c
      const near = [a, u, c].reduce((m, v) => Math.abs(p - v) < Math.abs(p - m) ? v : m)
      row[i] += [0, a, u, a + u >> 1, near][kind]
    }
    out.push(Array.from({ length: w }, (_, x) => [0, 1, 2].map(k => row[x * 6 + k * 2] << 8 | row[x * 6 + k * 2 + 1]).join())); above = row
  }
  return out
}
test('a turned file holds every pixel of the print, clockwise', async () => {
  const w = 37, h = 300, data = new Uint16Array(w * h * 4).map((_, i) => i * 2654435761 >>> 7)
  const png = createPNG(w, h); await png.add(data)
  const file = await png.end(), plain = await pixels(file)
  const clockwise = p => p[0].map((_, x) => p.map(r => r[x]).reverse())
  let expected = plain
  for (let q = 1; q < 4; q++) { expected = clockwise(expected); assert.deepEqual(await pixels(await turnPNG(file, q)), expected) }
})
test('an upright sheet keeps its place in the trays, and every part goes under', () => {
  for (let q = 0; q < 4; q++) {
    const s = new Sheet(1.5); s.lay(1.5, q)
    assert.equal(+(s.gap - 2 * s.wide).toFixed(9), +(trays.gap - 1).toFixed(9))
    // The corner of the exposed sheet which lies at the back left of the tray.
    const [u, v] = s.own(-s.wide, -s.deep)
    assert.deepEqual([u, v].map(n => +n.toFixed(6)), [[-.5, -.333333], [-.5, .333333], [.5, .333333], [.5, -.333333]][q])
    s.carry(1)
    for (let i = 0; i < 240 * 8; i++) s.step()
    assert.ok(s.drowned && s.lying && s.tray === 1)
  }
})
test('tools in front of the sheet make room when it turns, and come back', () => {
  const m = new Motion(shapes); m.reset(1.5)
  const front = shapes.findIndex(s => s.front), y = m.tools[front].goal.y
  m.turnPaper(); assert.ok(Math.abs(m.tools[front].goal.y - y - 1 / 6) < 1e-3)
  for (let i = 0; i < 480; i++) m.step()
  assert.ok(Math.abs(m.pose().angle - Math.PI / 2) < 1e-4)
  m.clearPaper(); assert.ok(Math.abs(m.tools[front].goal.y - y) < 1e-9)
})
test('an upright photograph fills an upright sheet as a wide one fills a wide sheet', () => {
  const s = { x: 0, y: 0, bend: flatSheet, zoom: 1, focus: 0, aperture: 8, aspect: 1.5, format: '120', color: true }
  const wide = filmSpot({ ...s, angle: 0, frame: 1.5 }, { width: 84000, height: 56000 }), tall = filmSpot({ ...s, angle: Math.PI / 2, frame: 1 / 1.5 }, { width: 56000, height: 84000 })
  const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1, `${a} ${b}`))
  near(wide(0, 0).slice(0, 2), [0, 0]); near(wide(1, 1).slice(0, 2), [84000, 56000])
  near(tall(0, 0).slice(0, 2), [56000, 0]); near(tall(1, 1).slice(0, 2), [0, 84000])
  near([wide(.3, .6)[2]], [tall(.3, .6)[2]])
})
test('the gradient darkens in even steps for the eye', () => {
  const L = Y => Y > .008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y, at = [0, .25, .5, .75, 1].map(t => L(wedge(t))), step = at.slice(1).map((v, i) => at[i] - v)
  for (const s of step) assert.ok(Math.abs(Math.abs(s) - 25) < 4, at.join())
})
