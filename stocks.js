// What makes each film and paper itself, told on the bench. Numbers and curves
// come from the same measurements which make the picture.
import { granularity, luma } from './film.js'
import { cloudSigma, paper as grains } from './grain.js'
import { wavelengths } from './spectra.js'

export const notes = {
  kodak_portra_400: ['ISO 400 color negative', 'Soft contrast and a long range. Made for skin.'],
  kodak_ektar_100: ['ISO 100 color negative', 'Vivid color and the finest grain here.'],
  fujifilm_pro_400h: ['ISO 400 color negative', 'Gentle highlights. Discontinued in 2021.'],
  fujifilm_provia_100f: ['ISO 100 slide', 'Even, neutral color with fine grain.'],
  fujifilm_velvia_100: ['ISO 100 slide', 'Strong color and deep blacks, for landscape.'],
  kodak_ektachrome_100: ['ISO 100 slide', 'Clean, neutral color. Back since 2018.'],
  kodak_kodachrome_64: ['ISO 64 slide', 'Dyes added in the process. Ended in 2009.'],
  kodak_portra_endura: ['Color paper', 'Moderate contrast, for portraits.'],
  kodak_endura_premier: ['Color paper', 'Deep blacks and rich color.'],
  kodak_supra_endura: ['Color paper', 'More contrast and color than Portra Endura.'],
  kodak_ultra_endura: ['Color paper', 'High contrast and strong color.'],
  kodak_ektacolor_edge: ['Color paper', 'An everyday paper of photo labs.'],
  fujifilm_crystal_archive_typeii: ['Color paper', 'An everyday paper with true hues.'],
  kodak_2383: ['Cinema print film', 'Made for projection. Very deep blacks.'],
  kodak_2393: ['Cinema print film', 'Deeper blacks and color than 2383.'],
  kodak_radiance_iii: ['Reversal paper', 'Prints slides directly. Soft color.'],
  kodak_radiance_iii_copy: ['Reversal paper', 'Made for copying prints. Soft color.'],
  kodak_radiance_iii_hc: ['Reversal paper', 'Steeper. Keeps the color of a slide.'],
  mono: ['B&W film and paper', 'An invented ISO 400 film on graded paper.'],
}
const at = (g, d, h, c) => {
  const p = Math.max(0, Math.min(g.length - 1.001, (h - g[0]) / (g.at(-1) - g[0]) * (g.length - 1))), i = Math.floor(p)
  return d[i][c] * (1 - p + i) + d[i + 1][c] * (p - i)
}
// Steepness and length of the curve, and the deepest tone. A paper is judged by
// the eye, a film by its green layer.
export function facts({ info, data }, prepared) {
  const g = data.log_exposure, film = info.stage === 'filming'
  const eye = h => -Math.log10(Math.max(1e-4, prepared.view(prepared.develop([h, h, h])).reduce((t, v, i) => t + v * luma[i], 0) / .955))
  const tone = film ? h => at(g, data.density_curves, h, 1) : eye, slope = h => Math.abs(tone(h + .1) - tone(h - .1)) / .2
  const hs = Array.from({ length: 121 }, (_, i) => g[0] + .1 + (g.at(-1) - g[0] - .2) * i / 120), all = hs.map(slope), top = Math.max(...all)
  const inside = hs.filter((_, i) => all[i] > top * .25)
  const out = { contrast: top, stops: (inside.at(-1) - inside[0]) / Math.log10(2) }
  if (!film) out.black = eye(prepared.reversal ? -9 : 9)
  return out
}
const colours = ['#d8776a', '#7fae7c', '#7d95cf'], W = 208, H = 84
function plot(label, left, right, lines, title) {
  const path = l => l.map(([x, y], i) => (i ? 'L' : 'M') + (x * W).toFixed(1) + ' ' + ((1 - y) * (H - 4) + 2).toFixed(1)).join('')
  return `<figure><figcaption>${label}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}"><path class="grid" d="M0 ${H - 1}H${W}M0 ${H / 2}H${W}"/>${lines.map((l, i) => `<path d="${path(l)}" stroke="${colours[i]}"/>`).join('')}</svg><p><span>${left}</span><span>${right}</span></p></figure>`
}
function curves({ data }) {
  const g = data.log_exposure, low = Math.min(...data.density_curves.flat()), span = Math.max(...data.density_curves.flat()) - low
  return [0, 1, 2].map(c => Array.from({ length: 65 }, (_, i) => [i / 64, (at(g, data.density_curves, g[0] + (g.at(-1) - g[0]) * i / 64, c) - low) / span]))
}
function sensitivity({ data }) {
  const peak = [0, 1, 2].map(c => Math.max(...data.log_sensitivity.map(r => r[c] ?? -9)))
  const a = wavelengths.indexOf(380), b = wavelengths.indexOf(720)
  return [0, 1, 2].map(c => wavelengths.slice(a, b + 1).map((_, i) => [i / (b - a), 10 ** ((data.log_sensitivity[a + i][c] ?? -9) - peak[c])]))
}
const row = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`
export function describe(key, name, profile, prepared, coarse = { size: 1, strength: 1 }) {
  const [kind, note] = notes[key], f = facts(profile, prepared), g = granularity[key], film = profile.info.stage === 'filming'
  const list = film ? [
    row('Granularity', `RMS ${g.rms}${g.estimate ? ', estimated' : ''}${coarse.strength > 1 ? `, made ${coarse.strength}× stronger` : ''}`), row('Dye clouds', `${cloudSigma * 4 * coarse.size} µm`),
    row('Contrast', f.contrast.toFixed(2)), row('Range', `${f.stops.toFixed(0)} stops`)]
    : [row('Contrast', f.contrast.toFixed(1)), row('Range', `${f.stops.toFixed(1)} stops`), row('Black', `density ${f.black.toFixed(1)}`),
      row('Dye droplets', `${grains.droplet * 2} µm`)]
  return `<section><h3>${name}</h3><p>${kind}. ${note}</p><dl>${list.join('')}</dl>
    ${plot('Density', 'less light', 'more light', curves(profile), 'Density of the three layers against exposure')}
    ${plot('Sensitivity', '380 nm', '720 nm', sensitivity(profile), 'Sensitivity of the three layers against wavelength')}</section>`
}
export const describeMono = (grade, coarse = { size: 1, strength: 1 }) => `<section><h3>B&amp;W</h3><p>${notes.mono.join('. ').replace('&', '&amp;')}</p><dl>${row('Granularity', 'RMS 17' + (coarse.strength > 1 ? `, made ${coarse.strength}× stronger` : ''))}${row('Paper grade', grade)}${row('Paper grains', `${grains.silver * 2} µm`)}</dl></section>`
