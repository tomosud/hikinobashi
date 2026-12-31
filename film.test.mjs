import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { headTransmission, neutralPack, paperExposure, prepareFilm, preparePaper } from './film.js'
import { cmf } from './spectra.js'

const profile = async key => JSON.parse(await readFile(new URL(`./profiles/${key}.json`, import.meta.url)))
const sets = [
  [['kodak_portra_400', 'kodak_ektar_100', 'fujifilm_pro_400h'],
    ['kodak_portra_endura', 'kodak_endura_premier', 'kodak_supra_endura', 'kodak_ultra_endura', 'kodak_ektacolor_edge',
      'fujifilm_crystal_archive_typeii', 'kodak_2383', 'kodak_2393']],
  [['fujifilm_provia_100f', 'fujifilm_velvia_100', 'kodak_ektachrome_100', 'kodak_kodachrome_64'],
    ['kodak_radiance_iii', 'kodak_radiance_iii_copy', 'kodak_radiance_iii_hc']],
]

test('the observer integrates equal energy to equal tristimulus values', () => {
  const [x, y, z] = cmf.map(c => c.reduce((a, b) => a + b))
  assert.ok(Math.abs(x / y - 1) < 2e-3 && Math.abs(z / y - 1) < 2e-3)
})
for (const [films, papers] of sets) for (const f of films) for (const p of papers) {
  test(`${f} on ${p}: grey prints neutral and tones stay in order`, async () => {
    const film = prepareFilm(await profile(f)), paper = preparePaper(await profile(p))
    const n = neutralPack(film, paper), head = headTransmission(n.pack)
    const print = (stops, extra = 0) => {
      const raw = paperExposure(film, paper, film.couple([stops, stops, stops].map(s => s * Math.log10(2))), head)
      return paper.view(paper.develop(raw.map(v => Math.log10(v * n.gain) + extra)))
    }
    for (const v of print(0)) assert.ok(Math.abs(v - .184) < 1e-4, String(v))
    const scale = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4].map(s => print(s)[1])
    for (let i = 1; i < scale.length; i++) assert.ok(scale[i] >= scale[i - 1] - 1e-4, scale.join(' '))
    assert.ok(scale[0] < .03 && scale.at(-1) > .75, scale.join(' '))
    if (process.env.SHOW) console.log(f, p, 'pack', n.pack.map(v => v.toFixed(0)).join('/'), [-4, -3, -2, -1, 1, 2, 3].map(s => s + ':' + print(s).map(v => v.toFixed(3)).join('/')).join(' '))
    // More light darkens a print from a negative and lightens one from a slide.
    assert.equal(print(0, .15)[1] > print(0)[1], film.reversal)
    assert.equal(film.reversal, paper.reversal)
  })
}
