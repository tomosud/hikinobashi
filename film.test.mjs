import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { headTransmission, neutralPack, paperExposure, prepareFilm, preparePaper } from './film.js'
import { cmf } from './spectra.js'

const profile = async key => JSON.parse(await readFile(new URL(`./profiles/${key}.json`, import.meta.url)))
const films = ['kodak_portra_400', 'kodak_ektar_100', 'fujifilm_pro_400h']
const papers = ['kodak_portra_endura', 'fujifilm_crystal_archive_typeii']

test('the observer integrates equal energy to equal tristimulus values', () => {
  const [x, y, z] = cmf.map(c => c.reduce((a, b) => a + b))
  assert.ok(Math.abs(x / y - 1) < 2e-3 && Math.abs(z / y - 1) < 2e-3)
})
for (const f of films) for (const p of papers) {
  test(`${f} on ${p}: grey prints neutral and tones stay in order`, async () => {
    const film = prepareFilm(await profile(f)), paper = preparePaper(await profile(p))
    const n = neutralPack(film, paper), head = headTransmission(n.pack)
    const print = stops => {
      const raw = paperExposure(film, paper, film.couple([stops, stops, stops].map(s => s * Math.log10(2))), head)
      return paper.view(paper.develop(raw.map(v => Math.log10(v * n.gain))))
    }
    for (const v of print(0)) assert.ok(Math.abs(v - .184) < 1e-4, String(v))
    const scale = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4].map(s => print(s)[1])
    for (let i = 1; i < scale.length; i++) assert.ok(scale[i] > scale[i - 1], scale.join(' '))
    assert.ok(scale[0] < .03 && scale.at(-1) > .75, scale.join(' '))
  })
}
