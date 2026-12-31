// The sheet on its way from the developer to the stop bath. The picture on
// screen and the chemistry share one shape, so the paper stops developing just
// where, and when, you see it go under. Lengths are paper widths.
import { settle, stepMS } from './motion.js'

export const trays = {
  gap: 1.36,    // from the middle of one tray to the next, for a sheet lying lengthwise
  depth: .07,   // liquid above the bottom of a tray
  rim: .05,     // the wall, above the liquid
  margin: .085, // free space around a sheet lying in a tray
}
const h = stepMS / 1000
export const quarters = [[1, 0], [0, 1], [-1, 0], [0, -1]] // cosine and sine
const hover = .34, droop = .3, sag = .34
const limit = (v, a, b) => Math.max(a, Math.min(b, v))
const smooth = t => { t = limit(t, 0, 1); return t * t * (3 - 2 * t) }
const turn = (a, x, y) => [Math.cos(a) * x - Math.sin(a) * y, Math.sin(a) * x + Math.cos(a) * y]

// A sheet held along one side hangs in an arc, and lies flat where it meets the
// bottom of the tray. s is the way along the paper from the side that is held.
// Returns how far out and how high that point is, keeping the paper's length.
export function hang(s, z, slope, bend, floor = -trays.depth) {
  const k = Math.max(.02, bend), at = t => [(Math.sin(slope + k * t) - Math.sin(slope)) / k, z + (Math.cos(slope + k * t) - Math.cos(slope)) / k]
  const down = Math.acos(limit(Math.cos(slope) + k * (floor - z), -1, 1)), touch = Math.max(0, (down - slope) / k)
  if (s <= touch) return at(s)
  return [at(touch)[0] + s - touch, floor]
}

export class Sheet {
  constructor(aspect = 1.5) { this.lay(aspect) }
  // Flat on the bottom of the developer tray. quarter: by how many quarter turns
  // it lies clockwise. The trays stand the same way. From here on u goes to the
  // right in the tray and v toward you, however the sheet itself is turned.
  lay(aspect = this.aspect, quarter = 0) {
    this.aspect = aspect; this.quarter = (quarter % 4 + 4) % 4
    const [w, h] = this.quarter % 2 ? [1 / aspect, 1] : [1, 1 / aspect]
    this.wide = w / 2; this.deep = h / 2; this.gap = trays.gap - 1 + w
    this.angle = this.va = this.slope = this.vs = this.bend = this.vb = 0
    this.z = -trays.depth; this.vz = 0; this.trim = 0
    this.tray = 0; this.held = null; this.even = this.over = false; this.time = 0
    this.side = [-1, 0]; [this.x, this.y] = this.rest(0); this.vx = this.vy = 0
    this.cache = null
  }
  // Half the paper's length across the side that is held.
  get half() { return this.wide * Math.abs(this.side[0]) + this.deep * Math.abs(this.side[1]) }
  // A point of the tray's right and front, on the sheet as it was exposed.
  own(x, y) { const [c, s] = quarters[this.quarter]; return [c * x + s * y, c * y - s * x] }
  // Where the middle of the held side is when the sheet lies in a tray.
  rest(tray) { return [tray * this.gap + this.side[0] * this.half, this.side[1] * this.half] }
  get lying() { return !this.held && this.z < -trays.depth + .002 }
  get level() { return this.held ? this.point(...this.held.at)[2] : this.z }

  // World position of a point of the paper, from its middle.
  point(u, v) {
    const [ex, ey] = this.side, s = this.half - u * ex - v * ey, t = v * ex - u * ey
    const [out, z] = hang(s, this.z, this.slope, this.bend), [x, y] = turn(this.angle, -out * ex - t * ey, -out * ey + t * ex)
    return [this.x + x, this.y + y, z]
  }
  // The point of the paper under a line of sight, given where that line meets
  // any level z. Null beside the sheet.
  find(ground) {
    let z = this.z < 0 ? 0 : this.z * .5, found = null
    for (let n = 0; n < 4; n++) {
      const [gx, gy] = ground(z), [x, y] = turn(-this.angle, gx - this.x, gy - this.y), [ex, ey] = this.side
      const out = -(x * ex + y * ey), t = -x * ey + y * ex, all = hang(2 * this.half, this.z, this.slope, this.bend)[0]
      const s = out / all * 2 * this.half, u = (this.half - s) * ex - t * ey, v = (this.half - s) * ey + t * ex
      found = Math.abs(u) < this.wide + .02 && Math.abs(v) < this.deep + .02 ? [limit(u, -this.wide, this.wide), limit(v, -this.deep, this.deep)] : null
      if (!found) return null
      z = Math.max(0, this.point(...found)[2])
    }
    return found
  }
  grab(u, v) {
    if (this.lying) {
      // Fingers hold the nearest side, or a corner when that is close.
      const x = u / this.wide, y = v / this.deep
      let a = Math.sign(x) * Math.abs(x) ** 4, b = Math.sign(y) * Math.abs(y) ** 4
      if (Math.abs(x) < .2 && Math.abs(y) < .2) { a = this.tray ? 1 : -1; b = 0 }
      const n = Math.hypot(a, b)
      this.side = [a / n, b / n]; [this.x, this.y] = this.rest(this.tray)
      this.vx = this.vy = 0
    }
    const [x, y] = this.point(u, v)
    this.even = false
    this.held = { at: [u, v], x, y, px: x, py: y, vx: 0, vy: 0, gx: 0, gy: 0 }
    this.trim = 0
  }
  aim(x, y) {
    if (!this.held) return
    const below = this.deep
    this.held.x = limit(x, -.9, this.gap + .9); this.held.y = limit(y, -below - .35, below + .35)
  }
  lift(d) { this.trim = limit(this.trim + d, -.45, .5) }
  release() {
    if (!this.held) return
    this.held = null; this.trim = 0
    this.tray = this.middle()[0] > this.gap / 2 ? 1 : 0
  }
  // Carry it over in one quick, even movement.
  carry(tray) {
    this.held = null; this.trim = 0
    if (this.lying) { this.side = [-1, 0]; [this.x, this.y] = this.rest(this.tray) }
    this.tray = tray; this.even = true; this.over = false
  }
  middle() {
    const [x, y] = turn(this.angle, -this.side[0] * hang(this.half, this.z, this.slope, this.bend)[0], -this.side[1] * hang(this.half, this.z, this.slope, this.bend)[0])
    return [this.x + x, this.y + y]
  }
  // The hand rises on the way out of a tray and comes down on the way into the
  // next, and never drags the paper through a wall.
  height() {
    const [x, y] = this.middle(), near = x > this.gap / 2 ? this.gap : 0
    // Carried over, it stays level and high until it is above the next tray.
    const way = Math.abs(x - this.tray * this.gap)
    if (this.even && way < .04) this.over = true
    const up = this.even ? this.over ? 0 : .42 : smooth(Math.hypot(x + (this.held?.gx ?? 0) - near, y + (this.held?.gy ?? 0)) / .56)
    let z = -trays.depth + (hover + trays.depth) * up + this.trim
    this.stuck = 0
    const { wide, deep } = this
    for (let i = 0; i < 24; i++) {
      const e = i % 6 / 2.5 - 1, [u, v] = i < 6 ? [e * wide, -deep] : i < 12 ? [e * wide, deep] : i < 18 ? [-wide, e * deep] : [wide, e * deep]
      const [px, py, pz] = this.point(u, v), tray = px > this.gap / 2 ? this.gap : 0
      const out = Math.max(Math.abs(px - tray) - wide, Math.abs(py) - deep) - trays.margin * .7
      if (out <= -.03) continue
      this.stuck = Math.max(this.stuck, smooth((out + .03) / .03) * smooth((trays.rim + .01 - pz) / .03))
      const drop = this.z - hang(this.half - u * this.side[0] - v * this.side[1], this.z, this.slope, this.bend, -9)[1]
      z = Math.max(z, trays.rim + .02 + drop - .5 * (1 - smooth((out + .03) / .04)))
    }
    // Lowered on purpose, it comes down slowly also after clearing a wall.
    if (this.trim < 0) z = Math.max(z, this.z - .03)
    return Math.max(-trays.depth, z)
  }
  step() {
    this.time += h
    const q = this.held
    if (this.lying && !this.moving) { this.cache ??= this.shape(); return false }
    this.cache = null
    const goal = this.height();
    // Up is quick, so that the paper clears the wall before it gets there.
    const wait = this.stuck;
    [this.z, this.vz] = settle(this.z, this.vz, goal, goal > this.z ? 24 : q ? 15 : 9)
    // In the air the free side hangs down; on the bottom the sheet is flat.
    const up = smooth((this.z + trays.depth) / .12) * (this.even ? .12 : 1);
    [this.slope, this.vs] = settle(this.slope, this.vs, droop * up, 12);
    [this.bend, this.vb] = settle(this.bend, this.vb, sag * up, 9)
    if (q) {
      // Lowering the hand above a tray also guides the sheet between its walls.
      const [mx, my] = this.middle(), ox = mx - (mx > this.gap / 2 ? this.gap : 0), room = trays.margin * .12
      const pull = smooth(-this.trim / .1) * smooth((.5 - Math.hypot(ox, my)) / .15), over = v => pull * (v - limit(v, -room, room))
      q.gx += (over(ox) - q.gx * (1 - pull)) * h * 5; q.gy += (over(my) - q.gy * (1 - pull)) * h * 5;
      [q.px, q.vx] = settle(q.px, q.vx, q.x - q.gx, 20 - 17 * wait);
      [q.py, q.vy] = settle(q.py, q.vy, q.y - q.gy, 20 - 17 * wait)
      // The free end trails a little behind the hand.
      const [ex, ey] = turn(this.angle, ...this.side), swing = limit((q.vx * ey - q.vy * ex) * -.07, -.16, .16) + .004 * Math.sin(this.time * 4.1);
      [this.angle, this.va] = settle(this.angle, this.va, swing, 9)
      const [x, y] = this.point(...q.at), dx = q.px - x, dy = q.py - y
      this.x += dx; this.y += dy; this.vx = dx / h; this.vy = dy / h
    } else {
      const [x, y] = this.rest(this.tray), far = Math.hypot(x - this.x, y - this.y), k = Math.min(1, .55 / Math.max(1e-9, far)) * (1 - .985 * wait);
      [this.angle, this.va] = settle(this.angle, this.va, 0, 9);
      [this.x, this.vx] = settle(this.x, this.vx, this.x + (x - this.x) * k, 8);
      [this.y, this.vy] = settle(this.y, this.vy, this.y + (y - this.y) * k, 8)
      if (far < 1e-4 && this.z < -trays.depth + 1e-4) { this.x = x; this.y = y; this.z = -trays.depth; this.angle = this.slope = this.bend = this.vx = this.vy = this.vz = this.va = this.vs = this.vb = 0 }
    }
    return true
  }
  get moving() { const [x, y] = this.rest(this.tray); return this.x !== x || this.y !== y || this.z !== -trays.depth || this.angle !== 0 }
  // Everything the shaders need, as four vectors.
  shape() {
    return this.cache ?? [this.x, this.y, this.angle, this.z, ...this.side, this.slope, this.bend, this.half, trays.depth, this.gap, this.aspect, ...quarters[this.quarter], this.wide, this.deep]
  }
  // Entirely under in the stop bath, also while a finger is still on it.
  get drowned() {
    const { wide, deep } = this
    return [[-wide, -deep], [wide, -deep], [-wide, deep], [wide, deep]].every(p => {
      const [x, y, z] = this.point(...p)
      return z < -.012 && Math.abs(x - this.gap) < wide + trays.margin && Math.abs(y) < deep + trays.margin
    })
  }
}

export const bathWGSL = /* wgsl */`
struct Carry { at: vec4f, hold: vec4f, tray: vec4f, way: vec4f } // x y angle height | side slope bend | half depth gap aspect | cos sin of its quarter turns, half its width and depth as it lies
// Way out from the held side, height, and slope there. See hang().
fn hang(s: f32, c: Carry) -> vec3f {
  let a = c.hold.z; let k = max(.02,c.hold.w); let floor = -c.tray.y;
  let rest = max(0.0,(acos(clamp(cos(a)+k*(floor-c.at.w),-1.0,1.0))-a)/k);
  // Differences of nearby cosines lose precision, products do not.
  let t = min(s,rest); let half = .5*k*t;
  let p = vec2f(cos(a+half),-sin(a+half))*2.0*sin(half)/k;
  if (s <= rest) { return vec3f(p.x,c.at.w+p.y,a+k*s); }
  return vec3f(p.x+s-rest,max(floor,c.at.w+p.y),0);
}
fn carried(uv: vec2f, c: Carry) -> array<vec3f,2> {
  let o = (uv-.5)*vec2f(1.0,1.0/c.tray.w); let q = vec2f(c.way.x*o.x-c.way.y*o.y,c.way.y*o.x+c.way.x*o.y); let e = c.hold.xy; let g = vec2f(-e.y,e.x);
  let h = hang(c.tray.x-dot(q,e),c); let l = -h.x*e+dot(q,g)*g;
  let cs = cos(c.at.z); let sn = sin(c.at.z);
  let n = -e*sin(h.z);
  return array<vec3f,2>(vec3f(c.at.x+cs*l.x-sn*l.y,c.at.y+sn*l.x+cs*l.y,h.y),vec3f(cs*n.x-sn*n.y,sn*n.x+cs*n.y,cos(h.z)));
}
`
