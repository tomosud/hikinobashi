// How strong is the camera curve baked into a finished photograph? Nothing in
// the file says so, but its highlights hold a clue. A soft shoulder crowds
// tones just below white and rarely reaches it. A hard limit leaves few tones
// there and piles the rest on white itself.
const step = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t) }

// Counts of the 256 code values over red, green and blue.
export function countTones(rgba) {
  const h = new Float64Array(256)
  for (let i = 0; i < rgba.length; i += 4) { h[rgba[i]]++; h[rgba[i + 1]]++; h[rgba[i + 2]]++ }
  return h
}

// 0 is plain linear light and 1 the full curve, whose white lies 4.7 stops
// above middle grey. Ordinary cameras stop near 3.8, which is 0.6 here, and
// that is the answer when the highlights tell nothing.
export const usual = .6
export function curveStrength(h) {
  const sum = (a, b) => { let t = 0; for (let i = a; i <= b; i++) t += h[i]; return t }
  const all = sum(0, 255) || 1, blown = sum(254, 255) / all, near = sum(236, 253) / all
  const share = blown / Math.max(1e-9, blown + near)
  const hard = step(.5, .85, share) * step(.0005, .005, blown)
  const soft = (1 - step(.02, .1, share)) * step(.005, .05, near)
  return usual + (1 - usual) * soft - .55 * hard
}

export function readStrength(source) {
  // Skip pixels instead of averaging them, so that code values stay exact.
  const k = Math.min(1, 1024 / Math.max(source.width, source.height))
  const small = new OffscreenCanvas(Math.max(1, Math.round(source.width * k)), Math.max(1, Math.round(source.height * k)))
  const c = small.getContext('2d', { willReadFrequently: true })
  c.imageSmoothingEnabled = false
  c.drawImage(source, 0, 0, small.width, small.height)
  return curveStrength(countTones(c.getImageData(0, 0, small.width, small.height).data))
}
