// What happened while the lamp was on: a list of [from, to, seconds].
const mix = (a, b, t) => a + (b - a) * t

export function between(a, b, t) {
  if (a === b || t === 0) return a
  const s = { ...a }
  for (const key of ['x', 'y', 'angle', 'focus', 'zoom']) if (key in a) s[key] = mix(a[key], b[key], t)
  s.bend = a.bend.map((v, i) => i < 2 ? b.bend[i] : mix(v, b.bend[i], t))
  s.tools = a.tools.map((p, i) => {
    const q = b.tools[i]
    if (p === q) return p
    const r = {}
    for (const key of ['x', 'y', 'z', 'scale', 'angle']) r[key] = mix(p[key], q[key], t)
    return r
  })
  return s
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

// Five bands at 1/3, 2/3, 1, 4/3 and 5/3 of the time. A cover card advances
// one band after each equal pulse; its edge is an exact cut across the sheet.
export const stripFactors = [1, 2, 3, 4, 5].map(n => n / 3)
export function testStrip(s, seconds) {
  return stripFactors.map((_, i) => {
    const a = { ...s, tools: [], strip: i ? i / 5 : -1 }
    return [a, a, seconds / 3]
  })
}
