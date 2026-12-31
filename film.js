// Emulsions, enlarger head and paper as spectral models.
//
// Photograph → scene spectrum → film layers → dye density → enlarger light →
// paper layers → print dyes → D50 viewing. Profile data comes from spektrafilm
// by Andrea Volpato (CC BY-SA 4.0); the staging follows its published model
// (GPLv3, as is this project: see LICENSE.txt).
// Everything is prepared here once per film / paper pair. The GPU evaluates
// the wavelength sums of negative and print for every pixel. Only the exposure
// of the film reads a table over chromaticity, integrated here beforehand.
import { cmf, count, daylight, dichroics, heatGlass, planck, wavelengths } from './spectra.js'

const L = [0, 1, 2]
const sum = (n, f) => { let t = 0; for (let i = 0; i < n; i++) t += f(i); return t }
const over = f => sum(count, f)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
export const multiply = (m, v) => m.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2])
const compose = (a, b) => a.map(r => L.map(j => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]))
export function invert(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C
  return [[A, c * h - b * i, b * f - c * e], [B, a * i - c * g, c * d - a * f], [C, b * g - a * h, a * e - b * d]]
    .map(r => r.map(v => v / det))
}

const xyzToRGB = [[3.2404542, -1.5371385, -.4985314], [-.969266, 1.8760108, .041556], [.0556434, -.2040259, 1.0572252]]
const bradford = [[.8951, .2664, -.1614], [-.7502, 1.7135, .0367], [.0389, -.0685, 1.0296]]
const D65 = [.95047, 1, 1.08883]
// XYZ under a source, adapted to the display white. Returns 3 × 81 weights
// which integrate a transmittance or reflectance directly to linear sRGB.
export function viewingWeights(source) {
  const norm = 1 / over(i => cmf[1][i] * source[i])
  const white = L.map(k => over(i => cmf[k][i] * source[i]) * norm)
  const from = multiply(bradford, white), to = multiply(bradford, D65)
  const adapt = compose(invert(bradford), bradford.map((r, k) => r.map(v => v * to[k] / from[k])))
  const m = compose(xyzToRGB, adapt)
  return L.map(k => wavelengths.map((_, i) =>
    (m[k][0] * cmf[0][i] + m[k][1] * cmf[1][i] + m[k][2] * cmf[2][i]) * source[i] * norm))
}
const D55 = daylight(5500), D50 = daylight(5000)
export const sceneWeights = viewingWeights(D55)
export const printWeights = viewingWeights(D50)
export const luma = [.2126729, .7151522, .072175]
// Tungsten halogen, 3400 K, behind heat-absorbing glass.
export const lamp = planck(3400).map((v, i) => v * heatGlass[i])
// The enlarging lens draws each wavelength at a slightly different size. Green
// is the reference. fringe: the largest difference, at 1 in lensColour.
export const fringe = 8e-4
export const lensColour = wavelengths.map(nm => Math.max(-1, Math.min(1, ((1000 / nm) ** 2 - (1000 / 546) ** 2) / 1.8)))
// The eye is only partly adapted to the lamp in a dark room.
const eye = lamp.map((v, i) => Math.pow(v, .62) * Math.pow(planck(5000)[i], .38))
export const easelWeights = (() => {
  const w = viewingWeights(eye)
  return w.map(row => row.map((v, i) => v * lamp[i] / eye[i]))
})()

// Subtractive colour head. Kodak CC units: 100 = one stop-log of density.
// A partly inserted dichroic wheel mixes filtered and clear light.
export function headTransmission(cc, filters = dichroics) {
  return wavelengths.map((_, i) => filters.reduce((t, f, k) =>
    t * (1 - (1 - f[i]) * (1 - 10 ** (-cc[k] / 100))), 1))
}

// Smooth reflectance for an RGB colour: a sigmoid of a quadratic in wavelength
// (Jakob & Hanika 2019), solved so its D55 colour returns the exact input.
const axis = wavelengths.map(nm => (nm - 580) / 200)
export function reflectanceFit(target, start = [0, 0, 0]) {
  let c = start.slice(), best = Infinity, damping = 1e-4
  const evaluate = q => {
    const rgb = [0, 0, 0], J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    for (let i = 0; i < count; i++) {
      const t = axis[i], u = q[0] * t * t + q[1] * t + q[2], r = 1 / Math.sqrt(1 + u * u)
      const s = .5 + .5 * u * r, d = .5 * r * r * r
      for (const k of L) {
        const w = sceneWeights[k][i]
        rgb[k] += w * s
        J[k][0] += w * d * t * t; J[k][1] += w * d * t; J[k][2] += w * d
      }
    }
    const e = L.map(k => rgb[k] - target[k])
    return { e, J, cost: e[0] ** 2 + e[1] ** 2 + e[2] ** 2 }
  }
  let now = evaluate(c)
  for (let n = 0; n < 60 && now.cost > 1e-13; n++) {
    const { J, e } = now
    const A = L.map(a => L.map(b => sum(3, k => J[k][a] * J[k][b])))
    const g = L.map(a => sum(3, k => J[k][a] * e[k]))
    for (const a of L) A[a][a] *= 1 + damping, A[a][a] += 1e-12
    const step = multiply(invert(A), g)
    const next = c.map((v, k) => v - step[k])
    const trial = evaluate(next)
    if (trial.cost < now.cost) { c = next; now = trial; damping = Math.max(1e-9, damping * .2) }
    else { damping *= 8; if (damping > 1e8) break }
    best = now.cost
  }
  return { c, error: Math.sqrt(best === Infinity ? now.cost : best) }
}
export const reflectance = c => axis.map(t => {
  const u = c[0] * t * t + c[1] * t + c[2]
  return .5 + .5 * u / Math.sqrt(1 + u * u)
})

// Chromaticity is a point on the three far faces of the RGB cube, so film
// exposure = max(rgb) × table(face, other two channels). Radiance scales out.
export const chromaSize = 33
const chromaScale = .5
let spectra
function chromaSpectra() {
  if (spectra) return spectra
  spectra = []
  const n = chromaSize - 1
  for (let face = 0; face < 3; face++) {
    // Walk from white so each solve starts beside a solved neighbour.
    const plane = Array.from({ length: chromaSize }, () => [])
    for (let y = n; y >= 0; y--) for (let x = n; x >= 0; x--) {
      const rgb = [0, 0, 0]
      rgb[face] = 1; rgb[(face + 1) % 3] = (x / n) ** 2; rgb[(face + 2) % 3] = (y / n) ** 2
      const near = plane[y][x + 1] ?? plane[y + 1]?.[x]
      plane[y][x] = reflectanceFit(rgb.map(v => v * chromaScale), near?.c)
    }
    spectra.push(plane.map(row => row.map(p => ({ r: reflectance(p.c).map(v => v / chromaScale), error: p.error }))))
  }
  return spectra
}

export function lookup(data, c, logH) {
  const g = data.log_exposure, last = g.length - 1
  const p = clamp((logH - g[0]) / (g[last] - g[0]) * last, 0, last), i = Math.min(last - 1, Math.floor(p))
  return data.density_curves[i][c] * (1 - p + i) + data.density_curves[i + 1][c] * (p - i)
}
const erf = x => {
  const t = 1 / (1 + .3275911 * Math.abs(x))
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-x * x)
  return x < 0 ? -y : y
}

// Inhibitor released by a developing layer (row) holds back a layer (column).
const couplers = [[.336, .353, .302], [.154, .319, .353], [.168, .226, .273]]
// In slide film the inhibitors act while the silver negative forms, which is
// the part of the maximum density missing from the dyes.
const slideCouplers = k => [[.12, .12, .06], [.08, .08, .06], [.06, .06, .06]].map(r => r.map(v => v * k))
const slideStrength = { fujifilm_velvia_100: .9, fujifilm_provia_100f: 1.3 }
// Relative size of the crystals in the three colour layers, and in the fast,
// medium and slow part of each. The absolute size follows from granularity.
const speck = { area: .2, layer: [1.6, 1.6, 3.2], sub: [2, 1, .5], uniform: [.97, .99, .97], base: .03 }
// Diffuse rms granularity × 1000: visual density 1.0, 48 µm aperture. Kodak
// gives colour negatives a print grain index instead, which has no conversion.
// Those two are estimates. Portra 400 is taken as fine as Pro 400H. Ektar 100
// has the index of Portra 400 at about 1.8 times its enlargement.
export const granularity = {
  fujifilm_provia_100f: { rms: 8 }, fujifilm_velvia_100: { rms: 8 }, kodak_ektachrome_100: { rms: 8 }, kodak_kodachrome_64: { rms: 10 },
  fujifilm_pro_400h: { rms: 4 }, kodak_portra_400: { rms: 4, estimate: true }, kodak_ektar_100: { rms: 2.2, estimate: true },
}
// Deviation of a dye cloud in micrometres. Clouds gather in clusters, about
// 15 µm across on colour negative film, and those are what is seen as grain.
export const cloudSigma = 3.75
// Coarser grain on request. size: clouds this many times larger. strength: the
// noise which many of them leave in an area. More strength than size means
// fewer clouds, each standing out more.
export const grains = { own: { size: 1, strength: 1 }, coarse: { size: 2, strength: 3 }, rough: { size: 3.5, strength: 7 }, extreme: { size: 6, strength: 14 } }
const spotSide = Math.sqrt(Math.PI * 24 ** 2), spotLoss = .908 // of a 48 µm spot; clouds of that size blur its rim
// The black-and-white film is made up. Its grain is that of a classic ISO 400
// film, 17 at a density of 1, and grows with the root of density as silver does.
export const silverGrain = .017 * spotSide

export function prepareFilm(profile) {
  const data = profile.data ?? profile
  const sensitivity = data.log_sensitivity.map(r => r.map(v => v == null ? 0 : 10 ** v))
  const [uv, uvWidth, ir, irWidth] = data.hanatos2025_adaptation_window_params
  const window = wavelengths.map(w => .25 * (1 + erf((w - uv) / (uvWidth * Math.SQRT2)))
    * (1 - erf((w - ir) / (irWidth * Math.SQRT2))))
  const layer = L.map(c => sensitivity.map((s, i) => s[c] * window[i] * D55[i]))
  const grey = layer.map(s => .184 * over(i => s[i]))
  // Hypothetical panchromatic emulsion for black-and-white work.
  const pan = wavelengths.map((w, i) => D55[i] * (.75 * Math.exp(-.5 * ((w - 425) / 38) ** 2)
    + .8 * Math.exp(-.5 * ((w - 530) / 45) ** 2) + .95 * Math.exp(-.5 * ((w - 612) / 27) ** 2)))
  const panGrey = .184 * over(i => pan[i])
  const n = chromaSize
  const chroma = new Float32Array(n * n * 3 * 4)
  let p = 0
  for (const face of chromaSpectra()) for (const row of face) for (const { r } of row) {
    for (const c of L) chroma[p++] = over(i => layer[c][i] * r[i]) / grey[c]
    chroma[p++] = over(i => pan[i] * r[i]) / panGrey
  }

  const size = data.log_exposure.length
  const floor = L.map(c => Math.min(...data.density_curves.map(r => r[c])))
  const curve = data.density_curves.map(r => r.map((v, c) => Math.max(0, v - floor[c])))
  const reversal = profile.info?.type === 'positive'
  const matrix = reversal ? slideCouplers(slideStrength[profile.info.stock] ?? 1) : couplers
  const top = L.map(c => Math.max(...curve.map(r => r[c])))
  const silver = reversal ? curve.map(r => r.map((v, c) => top[c] - v)) : curve
  // Published curves already include the inhibitors. Undo them for a grey
  // ramp, so a grey exposure returns exactly to the published density.
  const before = Array.from({ length: size }, () => [0, 0, 0])
  for (const c of L) {
    const shifted = data.log_exposure.map((h, i) => h - L.reduce((t, k) => t + silver[i][k] * matrix[k][c], 0))
    let j = 0
    for (let i = 0; i < size; i++) {
      const h = data.log_exposure[i]
      while (j < size - 2 && shifted[j + 1] < h) j++
      const f = clamp((h - shifted[j]) / Math.max(1e-9, shifted[j + 1] - shifted[j]), 0, 1)
      before[i][c] = curve[j][c] + (curve[j + 1][c] - curve[j][c]) * f
    }
  }
  // Poisson–binomial variance of the three grain sublayers, for 1 µm² of film.
  const peak = L.map(s => L.map(c => Math.max(...data.density_curves_layers.map(r => r[s][c]))))
  const grain = data.density_curves_layers.map(r => L.map(c => {
    const total = peak[0][c] + peak[1][c] + peak[2][c]
    return Math.sqrt(sum(3, s => {
      const part = peak[s][c] / total, top = peak[s][c] + speck.base * part
      const p = clamp((Math.max(0, r[s][c]) + speck.base * part) / top, 1e-6, 1)
      const particles = part / (speck.area * speck.layer[c] * speck.sub[s])
      return top * top / particles * p * (1 - p * speck.uniform[c])
    }))
  }))
  // Scale the crystals until a densitometer reads the published granularity.
  const eye = d => -Math.log10(over(i => cmf[1][i] * lamp[i] * 10 ** -(data.base_density[i] ?? 0) * 10 ** -L.reduce((t, c) => t + (data.channel_density[i][c] ?? 0) * d[c], 0)) / over(i => cmf[1][i] * lamp[i]))
  const reading = i => {
    const d = curve[i], shares = L.map(c => (eye(d.map((v, k) => k === c ? v + .01 : v)) - eye(d.map((v, k) => k === c ? v - .01 : v))) / .02)
    return Math.hypot(...L.map(c => shares[c] * grain[i][c])) / spotSide * spotLoss
  }
  let level = 0
  for (let i = 0; i < size; i++) if (Math.abs(eye(curve[i]) - 1) < Math.abs(eye(curve[level]) - 1)) level = i
  const told = granularity[profile.info?.stock], fine = told ? told.rms / 1000 / reading(level) : 1
  for (const row of grain) for (const c of L) row[c] *= fine
  const curves = new Float32Array(size * 12)
  for (let i = 0; i < size; i++) for (const c of L) {
    curves[i * 12 + c] = silver[i][c]
    curves[i * 12 + 4 + c] = before[i][c]
    curves[i * 12 + 8 + c] = grain[i][c]
  }
  // Dye and masking-coupler absorption. Unmeasured ends carry no light.
  const known = wavelengths.map((_, i) => data.base_density[i] != null && data.channel_density[i].some(v => v != null))
  const dyes = data.channel_density.map(r => r.map(v => v ?? 0))
  const base = data.base_density.map(v => v ?? 0)
  const halation = { strong: [.015, .005, 0], weak: [.08, .02, 0], no: [.3, .1, .015] }[profile.info?.antihalation ?? 'strong']
  return {
    rms: reading(level) * 1000, crystals: fine ** 2,
    chroma, curves, size, known, dyes, base, halation, layer, grey, reversal, couplers: matrix, top,
    clear: reversal ? top : [0, 0, 0], // density of film which saw no light
    range: [data.log_exposure[0], data.log_exposure[size - 1]],
    develop: logH => L.map(c => {
      const at = lookup({ log_exposure: data.log_exposure, density_curves: curve }, c, logH[c])
      return at
    }),
    // Per-pixel chemistry without diffusion, for calibration and tests.
    couple(logH) {
      const d = this.develop(logH)
      const held = L.map(c => logH[c] - d.reduce((t, v, k) => t + (reversal ? top[k] - v : v) * matrix[k][c], 0))
      return L.map(c => lookup({ log_exposure: data.log_exposure, density_curves: before }, c, held[c]))
    },
    expose(rgb) {
      const top = Math.max(...rgb), face = rgb.indexOf(top)
      const fit = reflectanceFit(rgb.map(v => v / top * chromaScale))
      const r = reflectance(fit.c)
      return L.map(c => top / chromaScale * over(i => layer[c][i] * r[i]) / grey[c])
    },
  }
}

// Colour paper is brightened: its white resin holds a dye which turns ultraviolet
// into blue light. Two of the measured papers show it, with a b* of -2.5 and
// -3.8. The curves of the others leave it out, so there it is added until the
// paper is as blue: 1 to 5 units of b* is what a maker aims for (US 6,521,399 B1).
export const paperBlue = -3
const glow = wavelengths.map(nm => Math.exp(-.5 * ((nm - 444) / (nm < 444 ? 14 : 32)) ** 2))
const toZ = [.0193339, .119192, .9503041], cubic = t => t > .008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116
export const blueOf = rgb => 200 * (cubic(rgb.reduce((t, v, k) => t + v * luma[k], 0)) - cubic(rgb.reduce((t, v, k) => t + v * toZ[k], 0) / D65[2]))
function brighten(base, known) {
  const lit = a => base.map((v, i) => -Math.log10(10 ** -v + a * glow[i]))
  const blue = a => { const b = lit(a); return blueOf(L.map(k => over(i => known[i] ? printWeights[k][i] * 10 ** -b[i] : 0))) }
  if (blue(0) < paperBlue + 1) return base
  let low = 0, high = .5
  for (let n = 0; n < 30; n++) { const a = (low + high) / 2; if (blue(a) > paperBlue) low = a; else high = a }
  return lit(low)
}

export function preparePaper(profile) {
  const data = profile.data ?? profile
  const size = data.log_exposure.length
  const sensitivity = L.map(c => data.log_sensitivity.map(r => r[c] == null ? 0 : 10 ** r[c]))
  const dyes = data.channel_density.map(r => r.map(v => v ?? 0))
  const known = wavelengths.map((_, i) => data.base_density[i] != null && data.channel_density[i].some(v => v != null))
  const bare = data.base_density.map(v => v ?? 0), base = profile.info?.support === 'paper' ? brighten(bare, known) : bare
  const curves = new Float32Array(size * 4)
  for (let i = 0; i < size; i++) for (const c of L) curves[i * 4 + c] = Math.max(0, data.density_curves[i][c])
  const develop = logH => L.map(c => Math.max(0, lookup(data, c, logH[c])))
  const seen = (w, d) => L.map(k => over(i => known[i]
    ? w[k][i] * 10 ** -(base[i] + dyes[i][0] * d[0] + dyes[i][1] * d[1] + dyes[i][2] * d[2]) : 0))
  // Reversal paper is white where it got the most light, not the least.
  const reversal = profile.info?.type === 'positive'
  const white = seen(printWeights, develop(Array(3).fill(reversal ? 9 : -9)))
  // As light as the display can show it without losing its tint.
  const gain = Math.min(.955 / (white[0] * luma[0] + white[1] * luma[1] + white[2] * luma[2]), 1 / Math.max(...white))
  return { data, size, sensitivity, reversal, dyes, base, known, curves, develop, gain,
    range: [data.log_exposure[0], data.log_exposure[size - 1]],
    view: d => seen(printWeights, d).map(v => v * gain) }
}

// Light reaching each paper layer through a negative of given dye density.
export function paperExposure(film, paper, density, head) {
  return L.map(c => over(i => film.known[i] ? lamp[i] * head[i] * paper.sensitivity[c][i]
    * 10 ** -(film.base[i] + film.dyes[i][0] * density[0] + film.dyes[i][1] * density[1] + film.dyes[i][2] * density[2]) : 0))
}

// Find the yellow and magenta pack and lamp level which print a photographed
// 18.4% grey card as a neutral 18.4% grey.
export function neutralPack(film, paper, filters = dichroics) {
  // First the exposure of each layer which prints the grey card neutral.
  // Starting where every layer responds, this works for any curve.
  const seen = aim => paper.view(paper.develop(aim)).map(v => Math.log(Math.max(1e-6, v) / .184))
  const scan = Array.from({ length: 141 }, (_, i) => paper.develop(Array(3).fill(-3 + i * .05)))
  const solve = (of, x, reach, low, high) => {
    for (let n = 0; n < 60; n++) {
      const r = of(x), h = 1e-3
      if (Math.max(...r.map(Math.abs)) < 1e-8) break
      const cols = L.map(k => of(x.map((v, i) => i === k ? v + h : v)).map((v, i) => (v - r[i]) / h))
      const step = multiply(invert(L.map(k => cols.map(q => q[k]))), r)
      if (!step.every(Number.isFinite)) break
      const damp = Math.min(1, ...step.map((v, i) => reach[i] / Math.abs(v)))
      x = x.map((v, i) => clamp(v - step[i] * damp, low[i], high[i]))
    }
    return x
  }
  const start = L.map(c => {
    const top = Math.max(...scan.map(d => d[c])), i = scan.findIndex(d => paper.reversal ? d[c] < top * .4 : d[c] > top * .4)
    return -3 + i * .05
  })
  const aim = solve(seen, start, [.3, .3, .3], [-3, -3, -3], [4, 4, 4])
  // Then the light and the filters which give that exposure.
  const card = film.couple([0, 0, 0])
  const [e, m, y] = solve(([e, m, y]) => paperExposure(film, paper, card, headTransmission([0, m, y], filters)).map((v, c) => Math.log10(v) + e - aim[c]),
    [0, 50, 50], [3, 40, 40], [-20, -60, -60], [20, 230, 230])
  const print = paperExposure(film, paper, card, headTransmission([0, m, y], filters)).map(v => Math.log10(v) + e)
  return { gain: 10 ** e, pack: [0, m, y], residual: seen(print) }
}

const profiles = new Map()
export async function profile(key) {
  if (!profiles.has(key)) {
    const res = await fetch(new URL('./profiles/' + key + '.json', import.meta.url), { cache: 'no-cache' })
    if (!res.ok) throw Error('Missing profile: ' + key)
    profiles.set(key, await res.json())
  }
  return profiles.get(key)
}
export async function loadStocks(filmKey, paperKey) {
  const [f, p] = await Promise.all([profile(filmKey), profile(paperKey)])
  const film = prepareFilm(f), paper = preparePaper(p)
  return { film, paper, ...neutralPack(film, paper) }
}
