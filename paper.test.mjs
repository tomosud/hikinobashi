import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { blueOf, preparePaper } from './film.js'
import { reliefSizes } from './surface.js'

// Height (Sq, µm) of the relief among waves of lo to hi mm, along a line.
function height(length, lo, hi, n = 512, trials = 60) {
  let seed = 9, sum = 0
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  const join = f => { const a = .5 * (1 - f) ** 2, c = .5 * f * f; return [a, 1 - a - c, c] }
  for (let t = 0; t < trials; t++) {
    const h = new Float64Array(n)
    for (const [mm, um] of reliefSizes) {
      const across = join(random()), start = random()
      const row = Array.from({ length: Math.ceil(length / mm) + 4 }, () => across.reduce((s, w) => s + w * (2 * random() - 1), 0))
      for (let i = 0; i < n; i++) { const p = i / n * length / mm + start, c = Math.floor(p); join(p - c).forEach((w, k) => { h[i] += um * w * row[c + k] }) }
    }
    for (let k = 1; k < n / 2; k++) {
      if (length / k < lo || length / k > hi) continue
      let a = 0, b = 0
      for (let i = 0; i < n; i++) { const q = 2 * Math.PI * (k * i % n) / n, v = h[i] * (.5 - .5 * Math.cos(2 * Math.PI * i / n)); a += v * Math.cos(q); b += v * Math.sin(q) }
      sum += 2 * (a * a + b * b) / n / n / .375
    }
  }
  return Math.sqrt(sum / trials)
}
test('the relief is as high as measured, at every width', () => {
  const peel = height(26, .3, 6.35) * .8, waves = height(3.2, .08, .8), rough = height(.4, .001, .08), fine = height(.04, .0002, .005)
  assert.ok(peel > .13 && peel < .44, 'orange peel ' + peel)
  assert.ok(waves > .3 && waves < 1.02, 'waves ' + waves)
  assert.ok(rough > .14 && rough < .22, 'roughness ' + rough)
  assert.ok(fine > .0015 && fine < .064, 'gelatin ' + fine)
})
test('colour paper is a slightly blue white, print film is not', () => {
  for (const f of readdirSync('profiles').filter(f => f.endsWith('.json'))) {
    const p = JSON.parse(readFileSync('profiles/' + f))
    if (p.info.stage !== 'printing') continue
    const paper = preparePaper(p), white = paper.view(paper.develop(Array(3).fill(paper.reversal ? 9 : -9))), blue = blueOf(white)
    assert.ok(Math.max(...white) <= 1 + 1e-9, f)
    if (p.info.support === 'paper') assert.ok(blue < -2.4 && blue > -4.6, f + ' ' + blue); else assert.ok(blue > 0, f)
  }
})
