// How hands, paper and tools move. A fixed 240 Hz step keeps the feel, and the
// exposure, independent of display refresh. Lengths are paper widths.
export const stepMS = 1000 / 240
const h = stepMS / 1000
const cross = (ax, ay, bx, by) => ax * by - ay * bx
const turn = (a, x, y) => [Math.cos(a) * x - Math.sin(a) * y, Math.sin(a) * x + Math.cos(a) * y]
const limit = (v, a, b) => Math.max(a, Math.min(b, v))

// Critically damped approach, integrated exactly. Stable at any stiffness.
export function settle(p, v, goal, rate, dt = h) {
  const d = p - goal, k = Math.exp(-rate * dt), w = (v + rate * d) * dt
  return [goal + (d + w) * k, (v - rate * w) * k]
}
// A hand held in the air is never still: slow drift with a trace of tremor.
export function sway(t, seed) {
  const a = .0011 * Math.sin(t * 5.1 + seed) + .0007 * Math.sin(t * 9.7 + seed * 2.3) + .00022 * Math.sin(t * 54 + seed)
  const b = .0010 * Math.sin(t * 4.3 + seed * 1.7) + .0008 * Math.sin(t * 8.1 + seed * .6) + .00022 * Math.sin(t * 58 + seed * 3)
  return [a, b]
}

// How quickly each tool follows the hand, and how high it is held at first.
const handling = [
  { rate: 19, hover: .36 }, { rate: 18, hover: .52 }, { rate: 27, hover: .36 }, { rate: 26, hover: .40 },
  { rate: 22, hover: 0 }, { rate: 17, hover: 0 }, { rate: 21, hover: .42 },
]

export class Motion {
  constructor(shapes) {
    this.shapes = shapes
    this.time = 0
    this.optics = { zoom: .93, focus: 0 }
    this.aim = { zoom: .93, focus: 0 }
    this.speed = { zoom: 0, focus: 0 }
    this.reset(1.5)
  }

  home(i) {
    const [x, y, angle] = this.shapes[i].rest
    const below = .5 / this.aspect - .3333
    return { x, y: i === 5 || i === 6 ? y + below : y, angle }
  }
  reset(aspect = this.aspect) {
    this.aspect = aspect
    this.tools = this.shapes.map((s, i) => {
      const p = this.home(i)
      return { ...p, z: 0, scale: 1, vx: 0, vy: 0, vz: 0, va: 0, vs: 0, goal: { ...p, scale: 1 }, height: 0, hover: handling[i].hover, seed: i * 1.9 }
    })
    this.clearPaper()
    this.held = null
    this.still = false
  }
  clearPaper() {
    this.paper = { x: 0, y: 0, angle: 0, vx: 0, vy: 0, va: 0, goal: { x: 0, y: 0, angle: 0 }, bend: [1, 1, 0, 0], lift: [0, 0], vb: [0, 0] }
    this.still = false
  }
  over(x, y) { return Math.abs(x) < .64 && Math.abs(y) < .5 / this.aspect + .14 }

  grabTool(i, x, y) {
    const t = this.tools[i], [lx, ly] = turn(-t.angle, x - t.x, y - t.y)
    this.held = { tool: i, lx, ly, x, y }
    this.still = false
  }
  // The dodging hand reaches in from the front of the bench.
  reach(x, y) {
    this.held = { tool: 6, lx: 0, ly: -.05, x, y, hand: true }
    this.still = false
  }
  grabPaper(x, y) {
    const p = this.paper, [lx, ly] = turn(-p.angle, x - p.x, y - p.y)
    this.held = { paper: true, lx, ly, x, y, fx: x, fy: y, vx: 0, vy: 0 }
    this.still = false
  }
  grabEdge(anchor, tilt) {
    const p = this.paper
    if (p.bend[0] !== anchor[0] || p.bend[1] !== anchor[1]) { p.bend = [...anchor, 0, 0]; p.lift = [0, 0]; p.vb = [0, 0] }
    this.held = { edge: true, tilt, from: tilt ? p.lift[1] : p.lift[0] }
    this.still = false
  }
  pull(amount) {
    const q = this.held, p = this.paper
    p.lift = q.tilt ? [0, limit(q.from + amount, 0, 1)] : [limit(q.from + amount, 0, 1), 0]
    this.still = false
  }
  point(x, y) { if (this.held) { this.held.x = x; this.held.y = y } }
  release() {
    const q = this.held
    this.held = null
    this.still = false
    if (!q) return
    if (q.paper) { const p = this.paper; p.vx = p.vy = p.va = 0; p.goal = { x: p.x, y: p.y, angle: p.angle } }
    if (q.tool == null) return
    const t = this.tools[q.tool]
    if (q.hand) { Object.assign(t.goal, this.home(6)); t.height = 0; return }
    // Over the paper a tool stays at its height. Elsewhere it is put down.
    t.goal.x = limit(t.x + t.vx * .04, -1.1, 1.1); t.goal.y = limit(t.y + t.vy * .04, -.85, .95 + .5 / this.aspect)
    if (!this.over(t.goal.x, t.goal.y)) t.height = 0
  }
  setHeight(i, z) { const t = this.tools[i]; t.height = t.hover = limit(z, 0, 1.2); this.still = false }
  resize(i, factor) { const g = this.tools[i].goal; g.scale = limit(g.scale * factor, .35, 2.4); this.still = false }
  rotate(i, a) { this.tools[i].goal.angle += a; this.still = false }
  nudgeTool(i, dx, dy) { const g = this.tools[i].goal; g.x += dx; g.y += dy; this.still = false }
  nudgePaper(dx, dy, a = 0) {
    const g = this.paper.goal
    g.x = limit(g.x + dx, -.45, .45); g.y = limit(g.y + dy, -.45, .45); g.angle += a; this.still = false
  }
  setOptics(patch) { Object.assign(this.aim, patch); this.still = false }

  // Advance one step. Returns false when everything has come to rest.
  step() {
    this.time += h
    if (this.still) return false
    let energy = this.held ? 1 : 0
    const near = (d, v) => { if (Math.abs(d) > 2e-6 || Math.abs(v) > 2e-5) energy = 1 }
    for (const key of ['zoom', 'focus']) {
      [this.optics[key], this.speed[key]] = settle(this.optics[key], this.speed[key], this.aim[key], 16)
      near(this.optics[key] - this.aim[key], this.speed[key])
    }
    const q = this.held
    this.tools.forEach((t, i) => {
      const held = q?.tool === i, g = t.goal, rate = handling[i].rate
      if (held) {
        const [sx, sy] = sway(this.time, t.seed), [ox, oy] = turn(t.angle, q.lx * t.scale, q.ly * t.scale)
        g.x = q.x + sx - ox; g.y = q.y + sy - oy
        if (!t.height && t.hover && this.over(q.x, q.y)) t.height = t.hover
      }
      // An arm has a top speed, so a distant tool sweeps in instead of jumping.
      const reach = Math.hypot(g.x - t.x, g.y - t.y), k = Math.min(1, .3 / Math.max(1e-9, reach))
      const ux = t.vx, uy = t.vy;
      [t.x, t.vx] = settle(t.x, t.vx, t.x + (g.x - t.x) * k, held ? rate : 13);
      [t.y, t.vy] = settle(t.y, t.vy, t.y + (g.y - t.y) * k, held ? rate : 13)
      if (held) {
        // Inertia swings the free end around the fingers.
        const [rx, ry] = turn(t.angle, -q.lx * t.scale, -q.ly * t.scale)
        t.va -= .5 * cross(rx, ry, t.vx - ux, t.vy - uy) / (rx * rx + ry * ry + .03)
      }
      [t.angle, t.va] = settle(t.angle, t.va, g.angle, held ? 15 : 20);
      [t.scale, t.vs] = settle(t.scale, t.vs, g.scale, 18)
      const z = t.height + (held && !q.hand ? (t.height ? .008 : .035) : 0);
      [t.z, t.vz] = settle(t.z, t.vz, z, held ? 13 : 10)
      if (t.z < 0) { t.z = 0; t.vz = 0 }
      near(reach, Math.hypot(t.vx, t.vy)); near(t.angle - g.angle, t.va); near(t.z - z, t.vz); near(t.scale - g.scale, t.vs)
    })

    const p = this.paper
    if (q?.paper) {
      // A fingertip drags the sheet across the board. Friction, spread over
      // the whole sheet, turns it until the pull runs through its centre.
      [q.fx, q.vx] = settle(q.fx, q.vx, q.x, 26);
      [q.fy, q.vy] = settle(q.fy, q.vy, q.y, 26)
      const [rx, ry] = turn(p.angle, q.lx, q.ly)
      const dx = q.fx - p.x - rx, dy = q.fy - p.y - ry
      const spread = .073 * (1 + 1 / this.aspect ** 2)
      p.angle += cross(rx, ry, dx, dy) / (rx * rx + ry * ry + spread)
      const [ax, ay] = turn(p.angle, q.lx, q.ly)
      p.x = limit(q.fx - ax, -.45, .45); p.y = limit(q.fy - ay, -.45, .45)
      p.goal = { x: p.x, y: p.y, angle: p.angle }
    } else {
      for (const [key, v] of [['x', 'vx'], ['y', 'vy'], ['angle', 'va']]) {
        [p[key], p[v]] = settle(p[key], p[v], p.goal[key], 22)
        near(p[key] - p.goal[key], p[v])
      }
    }
    for (const i of [0, 1]) {
      let [v, s] = settle(p.bend[2 + i], p.vb[i], p.lift[i], q?.edge ? 21 : 12)
      if (v < 1e-5 && p.lift[i] === 0) v = s = 0
      p.bend[2 + i] = v; p.vb[i] = s
      near(v - p.lift[i], s)
    }
    // The geometry blends one bend at a time.
    if (p.bend[2] && p.bend[3]) { if (p.lift[1] > p.lift[0]) p.bend[2] = 0; else p.bend[3] = 0 }
    this.cache = null
    if (!energy) this.still = true
    return true
  }

  // An immutable pose. The same object is returned while nothing moves.
  pose() {
    if (this.cache) return this.cache
    const p = this.paper
    return this.cache = { ...this.optics, x: p.x, y: p.y, angle: p.angle, bend: [...p.bend],
      tools: this.tools.map(t => ({ x: t.x, y: t.y, z: t.z + .002, scale: t.scale, angle: t.angle })) }
  }
}
