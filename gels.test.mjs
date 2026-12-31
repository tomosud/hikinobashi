import { test } from 'node:test'
import assert from 'node:assert/strict'
import { around, bands, fromSeen, gelBands, greyPaper, margins, toSeen, turned } from './gels.js'
import { wavelengths } from './spectra.js'

const times = (m, v) => m.map(r => r.reduce((t, k, i) => t + k * v[i], 0))
test('the three bands share out the whole spectrum', () => {
  for (const nm of wavelengths) {
    const parts = bands.map(f => f(nm))
    assert.ok(parts.every(p => p >= 0 && p <= 1))
    assert.ok(Math.abs(parts[0] + parts[1] + parts[2] - 1) < 1e-12, String(nm))
  }
  assert.ok(bands[0](650) > .999 && bands[1](540) > .999 && bands[2](450) > .999)
})
test('clear film leaves daylight white, and every sRGB color can be on the cel', () => {
  times(toSeen, [1, 1, 1]).forEach(v => assert.ok(Math.abs(v - 1) < .002, String(v)))
  for (let i = 0; i < 125; i++) {
    const rgb = [i % 5, Math.floor(i / 5) % 5, Math.floor(i / 25)].map(v => v / 4), w = times(fromSeen, rgb)
    assert.ok(w.every(v => v > -1e-3 && v < 1.002), rgb + ' ' + w)
    times(toSeen, w).forEach((v, k) => assert.ok(Math.abs(v - rgb[k]) < 1e-9))
  }
})
test('each filter passes its own band and next to nothing of the others', () => {
  for (const i of [0, 1, 2]) gelBands(i).forEach((v, k) => k === i ? assert.equal(v, .9) : assert.ok(v < .01))
  // One after the other, the three pass what a clear .904 of the light would.
  for (const k of [0, 1, 2]) assert.ok(Math.abs([0, 1, 2].reduce((t, i) => t + gelBands(i)[k], 0) - .904) < 1e-12)
})
test('black and white paper hardly notices the red filter', () => {
  const share = i => greyPaper.reduce((t, v, j) => t + v * bands[i](wavelengths[j]), 0) / greyPaper.reduce((a, b) => a + b)
  assert.ok(share(0) < .01 && share(1) > .05 && share(2) > .7, [0, 1, 2].map(share).join(' '))
})
test('clear film goes around any picture, widest where the pegs go', () => {
  for (const [w, h] of [[2100, 1400], [600, 1800], [1, 1]]) {
    const a = around(w, h), long = Math.max(w, h)
    assert.equal(a.width, w + 2 * a.side); assert.equal(a.height, h + a.side + a.top)
    assert.ok(Math.abs(a.top - long * margins.top) <= .5 && a.top >= a.side)
  }
})
test('turned to its negative, black becomes clear, white dense, and a color its opposite', () => {
  const clear = turned([0, 0, 0]), full = turned([1, 1, 1])
  assert.ok(clear.every(v => v > .8 && v <= 1), clear.join(' ')); assert.ok(full.every(v => v < .06), full.join(' '))
  // Brighter is always denser.
  let last = [2, 2, 2]
  for (let i = 0; i <= 20; i++) { const w = turned(Array(3).fill((i / 20) ** 2.2)); w.forEach((v, k) => assert.ok(v <= last[k] + 1e-9)); last = w }
  for (const i of [0, 1, 2]) {
    const w = turned([0, 1, 2].map(k => k === i ? .8 : .02))
    assert.ok(w[i] < Math.min(...[0, 1, 2].filter(k => k !== i).map(k => w[k])) * .5, i + ': ' + w.join(' '))
  }
})
