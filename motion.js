// How hands, paper and tools move. A fixed 240 Hz step keeps the feel, and the
// exposure, independent of display refresh. Lengths are paper widths.
import { anchorIndex, flatSheet, makeRoom } from './geometry.js'
import { celSlots, extent, firstSpare, isCel, overlaps } from './optics.js'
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

// How quickly each tool follows the hand, how high it is held at first, and
// how far it can be enlarged.
const handling = [
  { rate: 19, hover: .36, grow: 6 }, { rate: 18, hover: .52, grow: 14 }, { rate: 27, hover: .36, grow: 6 }, { rate: 26, hover: .40, grow: 6 },
  { rate: 22, hover: 0, grow: 6 }, { rate: 17, hover: 0, grow: 6 }, { rate: 21, hover: .42, grow: 2.4 },
  { rate: 18, hover: .5, grow: 5 }, { rate: 17, hover: .1, grow: 4 }, { rate: 17, hover: .1, grow: 4 }, { rate: 18, hover: .1, grow: 4 },
  { rate: 21, hover: .4, grow: 7 }, { rate: 20, hover: .4, grow: 7 }, { rate: 21, hover: .4, grow: 7 }, { rate: 20, hover: 0, grow: 6 },
]
const flatCurls = () => ({ bend: [...flatSheet], lift: Array(9).fill(0), vb: Array(9).fill(0) })

export class Motion {
  constructor(shapes) {
    this.shapes = shapes
    this.time = 0
    this.ceiling = 1.2 // just below the lens; it moves with the enlarger head
    // stop: position of the aperture ring, one unit for each f-stop from f/4.
    // warm, tint: the filters in the colour head, -1 to 1.
    this.optics = { zoom: .93, focus: 0, stop: 2, warm: 0, tint: 0 }
    this.aim = { ...this.optics }
    this.speed = { zoom: 0, focus: 0, stop: 0, warm: 0, tint: 0 }
    this.reset(1.5)
  }

  home(i) {
    const [x, y, angle] = this.shapes[i].rest
    // An upright sheet reaches further to the front.
    const a = this.paper?.goal.angle ?? 0, below = .5 * Math.abs(Math.sin(a)) + .5 / this.aspect * Math.abs(Math.cos(a)) - .3333
    return { x, y: this.shapes[i].front ? y + below : y, angle }
  }
  hand(i) { return handling[this.shapes[i].base] }
  // Which tools are out. The first of each always is.
  get out() { return this.tools.map((t, i) => i).filter(i => !this.tools[i].away) }
  // More of the same, a little to the side of tool i. Returns its number, or -1
  // when there is no room left. A cel has places of its own.
  roomFor(i) {
    const own = this.shapes[i].kind === this.shapes[celSlots[0]].kind
    return this.tools.findIndex((t, k) => t.away && (own ? celSlots.includes(k) : k >= firstSpare))
  }
  add(i) {
    const to = i === null || this.shapes[i].id === 'hand' ? -1 : this.roomFor(i), t = this.tools[i]
    if (to < 0) return -1
    if (to >= firstSpare) {
      const like = this.shapes[i].base, n = this.out.filter(k => this.shapes[k].base === like).length, [x, y, a] = this.shapes[like].rest
      this.shapes[to] = { ...this.shapes[like], rest: [x + .035 * n, y + .03 * n, a + .06 * n] }
    }
    const copy = { ...t, away: false, vx: 0, vy: 0, vz: 0, va: 0, vs: 0, seed: to * 1.9, goal: { ...t.goal } }
    if (t.lift) for (const key of ['bend', 'lift', 'vb']) copy[key] = [...t[key]]
    // Towards the middle of the bench, where there is room.
    copy.goal.x += t.goal.x > 0 ? -.11 : .11; copy.goal.y += t.goal.y > .2 ? -.07 : .07; copy.goal.angle += .06
    if (!copy.height && this.covers(to, copy.goal)) copy.height = copy.hover
    this.tools[to] = copy; this.still = false; this.cache = null
    return to
  }
  // A cel kept from last time, at its own place.
  bring(i) { this.tools[i].away = false; this.still = false; this.cache = null }
  // Only what add() laid out can be taken away.
  extra(i) { return i > celSlots[0] }
  remove(i) { if (!this.extra(i)) return; if (this.held?.tool === i || this.held?.on === i) this.held = null; this.tools[i].away = true; this.still = false; this.cache = null }
  reset(aspect = this.aspect) {
    this.aspect = aspect
    const were = this.tools
    this.tools = this.shapes.map((s, i) => {
      const p = this.home(i)
      return { ...p, z: 0, scale: 1, vx: 0, vy: 0, vz: 0, va: 0, vs: 0, spread: 0, vp: 0, neg: 0, vn: 0, soft: 0, vo: 0, goal: { ...p, scale: 1, neg: 0, soft: 0 }, height: 0, hover: handling[s.base].hover, seed: i * 1.9, away: were ? were[i].away : this.extra(i), ...isCel(i) && flatCurls() }
    })
    this.clearPaper()
    this.held = null
    this.still = false
  }
  clearPaper() {
    const lay = () => { this.paper = { x: 0, y: 0, angle: 0, vx: 0, vy: 0, va: 0, goal: { x: 0, y: 0, angle: 0 }, ...flatCurls() } }
    if (this.paper) this.around(lay); else lay()
    this.still = false
  }
  over(x, y) { const [u, v] = turn(-this.paper.angle, x, y); return Math.abs(u) < .64 && Math.abs(v) < .5 / this.aspect + .14 }

  // Any part of a tool above the sheet counts, however far out its centre is.
  covers(i, at = this.tools[i]) {
    const p = this.paper, [x, y] = turn(-p.angle, at.x - p.x, at.y - p.y)
    return overlaps({ x, y, angle: at.angle - p.angle, scale: at.scale }, this.shapes[i], .52, .5 / this.aspect + .02)
  }

  size(i) { return extent(this.shapes[i].kind, this.tools[i].scale) }
  grabTool(i, x, y) {
    const t = this.tools[i], size = this.size(i), [lx, ly] = turn(-t.angle, (x - t.x) / size, (y - t.y) / size)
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
  // Every corner and edge keeps its own curl. The sheet has one tilt. on: the
  // number of a cel, which bends in the same way.
  grabEdge(anchor, tilt, on = null) {
    const p = on === null ? this.paper : this.tools[on], i = tilt ? 8 : anchorIndex(anchor)
    if (tilt && (p.bend[9] !== anchor[0] || p.bend[10] !== anchor[1])) { p.bend.splice(8, 3, 0, ...anchor); p.lift[8] = p.vb[8] = 0 }
    this.held = { edge: true, on, bend: i, from: p.lift[i] }
    this.still = false
  }
  pull(amount) {
    const q = this.held, p = q.on === null ? this.paper : this.tools[q.on]
    p.lift[q.bend] = limit(q.from + amount, 0, 1)
    if (q.bend < 8) p.lift = makeRoom(p.lift, q.bend, q.on === null ? this.aspect : this.shapes[q.on].aspect)
    this.still = false
  }
  flatten(on = null) { (on === null ? this.paper : this.tools[on]).lift.fill(0); this.still = false }
  // Where the hand is. A tool in the air is held on the line of sight through
  // the pointer: (x, y) at height z, and (dx, dy) further for each unit of
  // height. So it stays under the pointer while it rises or comes down. `on`
  // says that the pointer is over the sheet, wherever the tool itself is.
  point(x, y, z = 0, dx = 0, dy = 0, on = false) { if (this.held) Object.assign(this.held, { x, y, z, dx, dy, on }) }
  range(i, scale) {
    const wide = this.shapes[i].reach * Math.max(0, extent(this.shapes[i].kind, scale) - 1)
    return [1.1 + wide, -.85 - wide, .95 + .5 / this.aspect + wide]
  }
  // spot: where the pointer meets the board, to put the tool down right there.
  release(spot) {
    const q = this.held
    this.held = null
    this.still = false
    if (!q) return
    if (q.paper) { const p = this.paper; p.vx = p.vy = p.va = 0; p.goal = { x: p.x, y: p.y, angle: p.angle } }
    if (q.tool == null) return
    const t = this.tools[q.tool]
    if (q.hand) { Object.assign(t.goal, this.home(6)); t.height = 0; return }
    // Over the paper a tool stays at its height. Elsewhere it is put down.
    const [side, back, front] = this.range(q.tool, t.scale)
    t.goal.x = limit(t.x + t.vx * .04, -side, side); t.goal.y = limit(t.y + t.vy * .04, back, front)
    if (q.on || this.over(t.goal.x, t.goal.y) || this.covers(q.tool, t.goal)) return
    t.height = 0
    if (!spot) return
    const size = this.size(q.tool), [ox, oy] = turn(t.angle, q.lx * size, q.ly * size)
    t.goal.x = limit(spot[0] - ox, -side, side); t.goal.y = limit(spot[1] - oy, back, front)
  }
  setHeight(i, z) { const t = this.tools[i]; t.height = t.hover = limit(z, 0, this.ceiling); this.still = false }
  setCeiling(z) { if (Math.abs(z - this.ceiling) > 1e-6) { this.ceiling = z; this.still = false } }
  resize(i, factor) {
    const t = this.tools[i], g = t.goal
    g.scale = limit(g.scale * factor, .35, this.hand(i).grow); this.still = false
    // Grown out over the sheet, it is held above it like any other tool.
    if (!t.height && this.covers(i, g)) t.height = t.hover
  }
  // Shape and surroundings change places. In use the card grows all around.
  invert(i, on) { this.tools[i].goal.neg = Number(on); this.still = false }
  soften(i, soft) { this.tools[i].goal.soft = limit(soft, 0, 1); this.still = false }
  putBack(i) { const t = this.tools[i]; t.lift?.fill(0); t.height = 0; t.hover = this.hand(i).hover; Object.assign(t.goal, this.home(i), { scale: 1, soft: 0 }, !isCel(i) && { neg: 0 }); this.still = false }
  rotate(i, a) { this.tools[i].goal.angle += a; this.still = false }
  nudgeTool(i, dx, dy) { const g = this.tools[i].goal; g.x += dx; g.y += dy; this.still = false }
  nudgePaper(dx, dy, a = 0) {
    const g = this.paper.goal
    g.x = limit(g.x + dx, -.45, .45); g.y = limit(g.y + dy, -.45, .45); g.angle += a; this.still = false
  }
  // Tools which rest in front of the sheet make room for it.
  around(change) {
    const rest = this.tools.map((t, i) => { if (t.away) return false; const h = this.home(i); return this.shapes[i].front && !t.height && Math.hypot(t.goal.x - h.x, t.goal.y - h.y) < 1e-6 })
    change()
    rest.forEach((at, i) => { if (at) Object.assign(this.tools[i].goal, this.home(i)) })
  }
  // A quarter turn clockwise, in one calm movement.
  turnPaper() { const p = this.paper; if (this.held?.paper) return; this.around(() => { p.goal.angle += Math.PI / 2 }); p.calm = true; this.still = false }
  setOptics(patch) { Object.assign(this.aim, patch); this.still = false }

  // Advance one step. Returns false when everything has come to rest.
  step() {
    this.time += h
    if (this.still) return false
    let energy = this.held ? 1 : 0
    const near = (d, v) => { if (Math.abs(d) > 2e-6 || Math.abs(v) > 2e-5) energy = 1 }
    for (const key in this.optics) {
      [this.optics[key], this.speed[key]] = settle(this.optics[key], this.speed[key], this.aim[key], key === 'stop' ? 26 : 16)
      near(this.optics[key] - this.aim[key], this.speed[key])
    }
    const q = this.held
    this.tools.forEach((t, i) => {
      if (t.away) return
      const held = q?.tool === i, g = t.goal, rate = this.hand(i).rate, size = this.size(i)
      if (held) {
        const [sx, sy] = sway(this.time, t.seed), [ox, oy] = turn(t.angle, q.lx * size, q.ly * size)
        const up = t.z - (q.z ?? t.z), dx = q.dx ?? 0, dy = q.dy ?? 0
        g.x = q.x + dx * up + sx - ox; g.y = q.y + dy * up + sy - oy
        if (!q.hand) { const [side, back, front] = this.range(i, t.scale); g.x = limit(g.x, -side, side); g.y = limit(g.y, back, front) }
        if (!t.height && t.hover && (q.on || this.over(q.x, q.y) || !q.hand && this.covers(i))) t.height = t.hover
      }
      // An arm has a top speed, so a distant tool sweeps in instead of jumping.
      const reach = Math.hypot(g.x - t.x, g.y - t.y), k = Math.min(1, .3 / Math.max(1e-9, reach))
      const ux = t.vx, uy = t.vy;
      [t.x, t.vx] = settle(t.x, t.vx, t.x + (g.x - t.x) * k, held ? rate : 13);
      [t.y, t.vy] = settle(t.y, t.vy, t.y + (g.y - t.y) * k, held ? rate : 13)
      if (held) {
        // Inertia swings the free end around the fingers.
        const [rx, ry] = turn(t.angle, -q.lx * size, -q.ly * size)
        t.va -= .5 * cross(rx, ry, t.vx - ux, t.vy - uy) / (rx * rx + ry * ry + .03)
      }
      [t.angle, t.va] = settle(t.angle, t.va, g.angle, held ? 15 : 20);
      [t.scale, t.vs] = settle(t.scale, t.vs, g.scale, 18)
      ;[t.neg, t.vn] = settle(t.neg, t.vn, g.neg, 24);
      [t.soft, t.vo] = settle(t.soft, t.vo, g.soft, 24)
      if (Math.abs(t.neg - g.neg) < 1e-3 && Math.abs(t.vn) < .01) { t.neg = g.neg; t.vn = 0 }
      near(t.neg - g.neg, t.vn); near(t.soft - g.soft, t.vo)
      const card = this.shapes[i].endless || t.neg && !this.shapes[i].film
      if (card || t.spread) {
        // Over the sheet it covers everything around it. On the table it is a card.
        const all = card && (t.height > 0 || this.covers(i)) ? 1 : 0;
        [t.spread, t.vp] = settle(t.spread, t.vp, all, 16)
        if (!all && t.spread < 1e-4) t.spread = t.vp = 0
        near(t.spread - all, t.vp)
      }
      const was = t.z, z = Math.min(this.ceiling, t.height + (held && !q.hand ? (t.height ? .008 : .035) : 0));
      [t.z, t.vz] = settle(t.z, t.vz, z, held ? 13 : 10)
      if (t.z < 0) { t.z = 0; t.vz = 0 }
      if (held) { t.x += (q.dx ?? 0) * (t.z - was); t.y += (q.dy ?? 0) * (t.z - was) }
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
      p.goal = { x: p.x, y: p.y, angle: p.angle }; p.calm = false
    } else {
      for (const [key, v] of [['x', 'vx'], ['y', 'vy'], ['angle', 'va']]) {
        [p[key], p[v]] = settle(p[key], p[v], p.goal[key], p.calm ? 9 : 22)
        near(p[key] - p.goal[key], p[v])
      }
    }
    for (const p of [this.paper, ...celSlots.map(i => this.tools[i])]) if (p && !p.away) p.lift?.forEach((goal, i) => {
      if (!goal && !p.bend[i] && !p.vb[i]) return
      let [v, s] = settle(p.bend[i], p.vb[i], goal, q?.edge ? 21 : 12)
      if (v < 1e-5 && goal === 0) v = s = 0
      p.bend[i] = v; p.vb[i] = s
      near(v - goal, s)
    })
    this.cache = null
    if (!energy) { this.still = true; p.calm = false }
    return true
  }

  // An immutable pose. The same object is returned while nothing moves.
  pose() {
    if (this.cache) return this.cache
    const p = this.paper, { stop, ...optics } = this.optics
    return this.cache = { ...optics, aperture: 4 * 2 ** (stop / 2), x: p.x, y: p.y, angle: p.angle, bend: [...p.bend],
      tools: this.tools.map(t => t.away ? null : ({ x: t.x, y: t.y, z: t.z + .002, scale: t.scale, angle: t.angle, spread: t.spread, neg: limit(t.neg, 0, 1), soft: limit(t.soft, 0, 1), ...t.bend && { bend: [...t.bend] } })) }
  }
}
