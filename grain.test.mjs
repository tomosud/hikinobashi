import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { grains, granularity, headTransmission, lensColour, neutralPack, prepareFilm, preparePaper } from './film.js'
import { cloudSigma, cloudStrength, dropletArea, dyeBands, dyeCube, grainFloats, grainOf, layerAbsorption, levels, newTrace, packGrain, paper, printNoise, silverArea, trace, usualGrain } from './grain.js'
import { filmSpot } from './engine.js'
import { flatSheet } from './geometry.js'
import { describe, notes } from './stocks.js'

const profile = async key => JSON.parse(await readFile(new URL(`./profiles/${key}.json`, import.meta.url)))
const pose = { x: 0, y: 0, angle: 0, bend: flatSheet, zoom: 1, focus: 0, aperture: 8, aspect: 1.5, format: '135', color: true }
const film = { width: 36000, height: 24000 }
const plain = { micron: 36000 / 4096, pitch: 61, table: [], dyes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], color: true }

test('every film reads its published granularity', async () => {
  for (const key in granularity) {
    const f = prepareFilm(await profile(key))
    assert.ok(Math.abs(f.rms - granularity[key].rms) < 1e-6, key)
    // The crystals this takes are of a size which real ones have.
    const across = Math.sqrt(f.crystals * .2)
    assert.ok(across > .15 && across < .8, `${key} ${across}`)
  }
})
test('the sheet notes the right place on the film, in real lengths', () => {
  const at = filmSpot(pose, film)
  assert.deepEqual(at(0, 0).slice(0, 2).map(Math.round), [0, 0])
  assert.deepEqual(at(1, 1).slice(0, 2).map(Math.round), [36000, 24000])
  const large = filmSpot({ ...pose, zoom: 2 }, film)
  assert.deepEqual(large(1, 1).slice(0, 2).map(Math.round), [27000, 18000])
  // f/8 at 6.9 times: the lens alone spreads a point by .42 × .55 × 8 × 7.9 µm.
  const spread = Math.sqrt(at(.5, .5)[2] - cloudSigma ** 2) * 250 / 36
  assert.ok(Math.abs(spread - 14.7) < 1.5, String(spread))
})
test('grain is lost out of focus, in motion, and on lifted paper', () => {
  const sigma = (...states) => { const t = newTrace(1); states.forEach(s => trace(t, 1, filmSpot({ ...pose, ...s }, film))); return grainOf([t], plain).layers[0].map[31][2] }
  const still = sigma({})
  assert.ok(sigma({ focus: .2 }) > still * 1.6)
  assert.ok(sigma({}, { x: .002 }) > still * 3)
  const bend = [...flatSheet]; bend[3] = .4
  const t = newTrace(1); trace(t, 1, filmSpot({ ...pose, bend }, film))
  const map = grainOf([t], plain).layers[0].map
  assert.ok(map.at(-1)[2] > map[0][2] * 2)
})
test('several exposures share the paper by their light', () => {
  const list = [1, 3].map((seconds, i) => { const t = newTrace(i); trace(t, seconds, filmSpot(pose, film)); return t })
  assert.deepEqual(grainOf(list, plain).layers.map(l => [l.seed, l.map[0][3]]), [[1, .75], [0, .25]])
  assert.equal(packGrain({ ...usualGrain() }).length, grainFloats)
})
test('particles of the paper add up to its density', () => {
  assert.ok(Math.abs(layerAbsorption(1, cloudStrength) - paper.most) < 1e-6)
  // Light through droplets at random, counted.
  let hit = 0, seed = 1
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647, r = paper.droplet, n = 200000
  for (let i = 0; i < n; i++) { const s = r * (.7 + .6 * random()), x = (random() - .5) * 4 * r, y = (random() - .5) * 4 * r, t = 1 - (x * x + y * y) / s / s; hit += 1 - Math.exp(-paper.dye * Math.sqrt(Math.max(0, t))) }
  assert.ok(Math.abs(hit / n * 16 * r * r / dropletArea - 1) < .02)
  assert.ok(silverArea > .25 && silverArea < .35)
})
test('white paper holds no dye, only its own colour', async () => {
  for (const key of ['kodak_portra_endura', 'kodak_supra_endura', 'kodak_ektacolor_edge', 'kodak_endura_premier', 'fujifilm_crystal_archive_typeii', 'kodak_radiance_iii']) {
    const p = preparePaper(await profile(key)), white = p.view(p.develop(Array(3).fill(p.reversal ? 9 : -9)))
    const none = dyeCube(p, true)[0]
    // What the magnifier takes for no dye is the paper after no light.
    white.forEach((v, k) => assert.ok(Math.abs(Math.exp(-none[k]) - v) < 1e-3, `${key} ${k}`))
  }
  // A print from before the cube was kept has a white of its own as well.
  const { cube, ...old } = usualGrain(), packed = packGrain(old)
  assert.ok(packed.at(-2) > 1 && packed[grainFloats - 4 * 216] > .05)
})
test('dense grain prints light from a negative and dark from a slide', async () => {
  for (const [a, b, sign] of [['kodak_portra_400', 'kodak_portra_endura', -1], ['fujifilm_provia_100f', 'kodak_radiance_iii', 1]]) {
    const f = prepareFilm(await profile(a)), p = preparePaper(await profile(b)), n = neutralPack(f, p)
    const table = printNoise({ film: f, paper: p, ...n }, { color: true })
    assert.equal(table.length, levels * 3)
    for (const c of [0, 1, 2]) assert.ok(table[c * levels + 6][c] * sign > .1, `${a} ${c} ${table[c * levels + 6]}`)
    for (const [c, row] of dyeBands(p, true).entries()) assert.equal(row[c], 1)
  }
  assert.ok(headTransmission([0, 0, 0]).every(v => v > 0))
})
test('coarser grain is larger and stronger, on the easel as on the paper', async () => {
  const list = Object.values(grains)
  list.slice(1).forEach((g, i) => assert.ok(g.size > list[i].size && g.strength / g.size > list[i].strength / list[i].size))
  assert.deepEqual(grains.own, { size: 1, strength: 1 })
  const spread = grain => filmSpot(pose, { ...film, grain })(.5, .5)[2]
  assert.ok(Math.abs(spread(grains.rough) - spread(grains.own) - cloudSigma ** 2 * (grains.rough.size ** 2 - 1)) < 1e-6)
  const f = prepareFilm(await profile('kodak_portra_400')), p = preparePaper(await profile('kodak_portra_endura')), n = neutralPack(f, p)
  const [a, b] = [1, 3].map(s => printNoise({ film: f, paper: p, ...n }, { color: true }, s))
  assert.ok(Math.abs(b[6][0] / a[6][0] - 3) < .01)
})
test('the lens spreads the colours to both sides of green', () => {
  assert.ok(lensColour.every((v, i) => Math.abs(v) <= 1 && (!i || v <= lensColour[i - 1])))
  assert.ok(lensColour[0] === 1 && lensColour.at(-1) < -.5)
})
test('every film and paper has a description', async () => {
  const page = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  for (const id of ['film', 'paper']) for (const [, key] of page.match(new RegExp(`<select id="${id}">.*?</select>`))[0].matchAll(/value="(\w+)"/g)) {
    assert.ok(notes[key], key)
    const raw = await profile(key), card = describe(key, key, raw, id === 'film' ? prepareFilm(raw) : preparePaper(raw))
    assert.ok(!/NaN|undefined|Infinity/.test(card), key)
  }
})
