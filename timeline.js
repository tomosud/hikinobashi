// What happened while the lamp was on: a list of [from, to, seconds].
const mix = (a, b, t) => a + (b - a) * t

export function between(a, b, t) {
  if (a === b || t === 0) return a
  const s = { ...a }
  for (const key of ['x', 'y', 'angle', 'focus', 'zoom', 'aperture', 'warm', 'tint']) if (key in a) s[key] = mix(a[key], b[key], t)
  s.bend = a.bend.map((v, i) => i > 8 ? b.bend[i] : mix(v, b.bend[i], t))
  s.tools = a.tools.map((p, i) => {
    const q = b.tools[i]
    if (p === q || !p || !q) return q
    const r = {}
    for (const key of ['x', 'y', 'z', 'scale', 'angle']) r[key] = mix(p[key], q[key], t)
    if (p.bend) r.bend = p.bend.map((v, k) => k > 8 ? q.bend[k] : mix(v, q.bend[k], t))
    for (const key of ['spread', 'neg', 'soft']) r[key] = mix(p[key] ?? 0, q[key] ?? 0, t)
    return r
  })
  return s
}

// How far apart two states can lie on the sheet, in sheet widths. The optics
// count by how far they move or blur a point at the corner of the picture, and
// brightness and colour so that a joined step stays within .002 stop.
function apart(a, b) {
  for (const key of ['color', 'format']) if (a[key] !== b[key]) return Infinity
  const by = key => Math.abs((b[key] ?? 0) - (a[key] ?? 0))
  let d = Math.hypot(b.x - a.x, b.y - a.y) + Math.abs(b.angle - a.angle) * .7
    + by('zoom') / a.zoom + by('focus') * (.02 + .99 * Math.max(a.focus ** 2, b.focus ** 2)) * (.5 + .9 * a.zoom / Math.min(a.aperture, b.aperture)) + by('aperture') / a.aperture * .1
    + (by('warm') + by('tint')) * .014
  a.bend.forEach((v, i) => { d += i > 8 ? (v === b.bend[i] ? 0 : Infinity) : Math.abs(v - b.bend[i]) * .9 })
  a.tools.forEach((p, i) => {
    const q = b.tools[i]
    if (!p || !q) { d += p === q ? 0 : Infinity; return }
    if (p.bend && p.bend !== q.bend) p.bend.forEach((v, k) => { d += k > 8 ? (v === q.bend[k] ? 0 : Infinity) : Math.abs(v - q.bend[k]) * 2 * p.scale })
    // Shadows of a tool near the lens move several times as far.
    if (p !== q) d += 4 * (Math.hypot(q.x - p.x, q.y - p.y) + Math.abs(q.z - p.z) + (Math.abs(q.angle - p.angle) * p.scale + Math.abs(q.scale - p.scale) + Math.abs((q.spread ?? 0) - (p.spread ?? 0)) + Math.abs((q.neg ?? 0) - (p.neg ?? 0)) + Math.abs((q.soft ?? 0) - (p.soft ?? 0)) * .1))
  })
  return d
}
// Slow movement arrives in far smaller steps than the integral needs. Join
// steps for as long as one straight, even movement passes within `tolerance`
// of every state on the way.
export class Joiner {
  constructor(tolerance, most = 12) { this.tolerance = tolerance; this.most = most; this.list = [] }
  push(step) {
    const list = this.list, last = list.at(-1)
    if (last && (list.length >= this.most || apart(last[1], step[0]) || !this.even([...list, step]))) {
      const done = this.flush()
      this.list = [step]
      return done
    }
    list.push(step)
    return []
  }
  even(list) {
    const a = list[0][0], b = list.at(-1)[1], total = list.reduce((t, s) => t + s[2], 0)
    if (apart(a, b) === Infinity) return false
    let time = 0
    return list.slice(0, -1).every(s => { time += s[2]; return apart(between(a, b, time / total), s[1]) <= this.tolerance })
  }
  flush() {
    const list = this.list
    this.list = []
    return list.length ? [[list[0][0], list.at(-1)[1], list.reduce((t, s) => t + s[2], 0)]] : []
  }
}

// Times are in milliseconds on the clock shared by pointer events and motion.
export class Exposure {
  constructor(start, seconds, state) {
    this.start = this.last = start
    this.end = start + seconds * 1000
    this.state = state
    this.path = []
  }

  sample(time, next) {
    const stop = Math.min(time, this.end)
    if (stop > this.last) {
      const to = between(this.state, next, (stop - this.last) / (time - this.last))
      const seconds = (stop - this.last) / 1000
      const prev = this.path.at(-1)
      if (prev && prev[0] === prev[1] && this.state === next && prev[0] === next) prev[2] += seconds
      else this.path.push([this.state, stop < time ? to : next, seconds])
      this.last = stop
    }
    this.state = next
  }

  // Completed segments so far. The caller integrates them while light is on.
  take() { return this.path.splice(0) }
  get seconds() { return (this.last - this.start) / 1000 }
}
