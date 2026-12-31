import { anchors, deform, flatSheet } from './geometry.js'
import { ask, colorPad, dial } from './controls.js'
import { createEngine, lensHeight, lensShift } from './engine.js'
import { newTrace } from './grain.js'
import { scaleBar } from './scale.js'
import { profile } from './film.js'
import { describe, describeMono, notes } from './stocks.js'
import { createScene } from './scene.js'
import { Motion, settle, stepMS } from './motion.js'
import { celAt, celSlots, face, feather, isCel, shapes } from './optics.js'
import { archive, connect, download, oriented, turnPrint } from './prints.js'
import { Sheet, trays } from './bath.js'
import { decodeHDR } from './radiance.js'
import { logo } from './logo.js'
import { sample } from './sample.js'
import { recall, remember, rememberCel } from './stash.js'
import { readStrength } from './tone.js'
import { Exposure, between } from './timeline.js'

const $ = id => document.getElementById(id)
const limit = (v, a, b) => Math.max(a, Math.min(b, v))
const canvas = $('scene'), bench = $('bench')
const motion = new Motion(shapes)
const developSeconds = 180, stopSeconds = 6, fixSeconds = 2.4
const flat = { x: 0, y: 0, angle: 0, bend: flatSheet }

let engine, scene
let settings = { color: true, grade: 2, format: '120', aspect: 1.5, frame: 1.5 } // proportions of the sheet, and of the negative
let stage = 'load'          // load, bench, wet, fixed, print
let busy = true, timer = 6, remaining = 0, total = 0
let photo = null, layers = [] // the photograph in the carrier, and all which reached this sheet
const sheet = new Sheet()    // the paper in the trays
let dips = [], soaked = 0, traces = []
let hung = { quarter: 0, angle: 0, goal: 0, speed: 0 }, stored = null // which way round the finished print lies
let run = null, waiting = null, pending = [], selected = null, focusLight = true
let progress = 0, fixing = 0, png = null
let dirty = true, clock = performance.now(), last = clock

const state = () => ({ ...settings, ...motion.pose() })
const options = () => ({ film: $('film').value, paper: $('paper').value, format: settings.format, grain: $('grain').value })

function notice(title, message) {
  $('notice').querySelector('h2').textContent = title
  $('notice').querySelector('p').textContent = message
  if (!$('notice').open) $('notice').showModal()
}
async function sure(title, message, go, stay = 'Cancel', picture = '') {
  const d = $('sure'), [no, yes] = d.querySelectorAll('.choices button'), img = d.querySelector('img')
  img.hidden = !picture; if (picture) img.src = picture; else img.removeAttribute('src')
  d.querySelector('h2').textContent = title; d.querySelector('p').textContent = message; no.textContent = stay; yes.textContent = go
  return await ask(d) === 'yes'
}
document.querySelectorAll('.close').forEach(b => b.onclick = () => b.closest('dialog').close())
$('help').onclick = () => { $('manual').showModal(); $('manual').scrollTop = 0; history.pushState({ help: true }, '') }
// Out of the help again: Back above the text, Esc, a click beside it, or the
// browser's own way back.
$('manual').onclose = () => { if (history.state?.help) history.back() }
const besideHelp = e => { const r = $('manual').getBoundingClientRect(); return e.target === $('manual') && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) }
let downBeside = false
$('manual').onpointerdown = e => { downBeside = besideHelp(e) }
$('manual').onclick = e => { if (downBeside && besideHelp(e)) $('manual').close() }
window.addEventListener('popstate', () => { if (!history.state?.help) $('manual').close(); else if (!$('manual').open) $('manual').showModal() })
if (history.state?.help) history.replaceState(null, '')

// ---- Camera -----------------------------------------------------------------
const keys = ['x', 'y', 'z', 'yaw', 'pitch', 'distance', 'shift']
const view = { x: 0, y: .02, z: .7, yaw: .5, pitch: .36, distance: 6.4, shift: 0 }
const viewSpeed = Object.fromEntries(keys.map(k => [k, 0]))
let viewGoal = { ...view }, viewName = 'work', viewRate = 7
const size = { width: 1, height: 1, ratio: 1 }
let quality = 1
const side = () => stage === 'bench' && innerWidth >= 760 ? 240 : 0 // room taken by the panel
function fitDistance(margin, w = 1, h = 1 / settings.aspect) {
  const usable = (size.width - side()) / size.height
  return Math.max(h / margin, w / (usable * margin)) / .597
}
// A tool can be raised past the eye, up to the lens. Step back far enough to
// keep it and the paper in sight, and return when it comes down again.
let near = null
const eyeHeight = () => view.z + Math.sin(view.pitch) * view.distance
function frameHeight() {
  const i = motion.held?.tool ?? selected
  const h = stage === 'bench' && i !== null ? Math.min(motion.tools[i].height, motion.ceiling) : 0
  const base = near ?? { z: viewGoal.z, distance: viewGoal.distance }, k = limit((h - .55) / .6, 0, 1), p = viewGoal.pitch
  const z = base.z + k * Math.max(0, h / 2 - base.z), up = h - z
  const distance = Math.max(base.distance, h && (up * Math.cos(p) + .12 + .36 * k) / .298 + up * Math.sin(p))
  near = distance > base.distance ? base : null
  if (near || viewGoal.distance !== distance) { viewGoal.z = near ? z : base.z; viewGoal.distance = distance; dirty = true }
}
function look(next = viewName, rate = 7) {
  viewName = next; near = null
  const d = fitDistance(.68), shift = -side() / size.width
  viewGoal = {
    bench: { x: 0, y: -.05, z: .8, yaw: .46, pitch: .33, distance: Math.max(4.9, d * 1.7) },
    work: { x: 0, y: .03, z: .03, yaw: .16, pitch: .84, distance: d * 1.12 },
    top: { x: 0, y: .02, z: 0, yaw: 0, pitch: 1.5, distance: d },
    tray: { x: sheet.gap / 2, y: .05, z: 0, yaw: 0, pitch: 1.08, distance: fitTrays() },
    stop: { x: sheet.gap, y: .03, z: 0, yaw: .06, pitch: 1.2, distance: fitDistance(.72, 2 * sheet.wide, 2 * sheet.deep) },
    print: { x: 0, y: .02, z: 0, yaw: 0, pitch: 1.553, distance: fitDistance(.8, ...hung.quarter % 2 ? [1 / settings.aspect, 1] : []) },
    // As through a grain focuser: 1 mm of the picture is 8 cm on the screen.
    grain: { x: stage === 'wet' || stage === 'fixed' ? sheet.tray * sheet.gap : 0, y: 0, z: 0, yaw: 0, pitch: 1.553, distance: .02 },
  }[next]
  viewGoal.shift = shift
  viewRate = rate; dirty = true
  frameHeight()
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === next))
}
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => look(b.dataset.view))
const fitTrays = () => Math.max((2 * sheet.deep + .42) / .8, (sheet.gap + 2 * sheet.wide + .36) * size.height / size.width) / .597
function resize() {
  size.width = Math.max(1, bench.clientWidth); size.height = Math.max(1, bench.clientHeight)
  look(viewName)
}
const pack = () => ({ ...size, ratio: Math.max(.5, Math.min(devicePixelRatio, 1.5) * quality), shift: view.shift })
const ground = (x, y, z = 0) => {
  const r = scene.rayAt(view, pack(), x, y), t = (z - r.o[2]) / Math.min(-1e-4, r.d[2])
  return [r.o[0] + r.d[0] * t, r.o[1] + r.d[1] * t]
}
const screen = p => scene.toScreen(view, pack(), p)
const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }

// ---- Room light -------------------------------------------------------------
const room = { lamp: 0, safe: 1, white: 0, time: 0, paper: 'project', tray: 0, exposure: 1, ripple: 0, head: 1, tools: true, beam: true, selected: -1 }
function lightRoom(dt) {
  // Between the button and the lamp the enlarger is dark: only the safelight.
  const lit = !!run || (stage === 'bench' && focusLight && !waiting)
  const goal = {
    lamp: lit ? (run ? 1 : .8) : 0,
    safe: stage === 'print' ? 0 : lit ? .25 : .9,
    white: stage === 'print' ? 1 : 0,
    // From above, the enlarger would stand between the eye and the paper.
    head: (stage === 'bench' || stage === 'load') && !(view.pitch > 1.1 && eyeHeight() > motion.ceiling) ? 1 : 0,
    ripple: stage === 'wet' ? sheet.held ? .19 : .13 : stage === 'fixed' ? .06 : 0,
  }
  // A tungsten filament warms fast and cools a little slower.
  const rate = { lamp: goal.lamp > room.lamp ? 24 : 13, safe: goal.safe > room.safe ? 2.6 : 12, white: 5, head: 6, ripple: 1.6 }
  let moving = false
  for (const key in goal) {
    const d = goal[key] - room[key]
    if (Math.abs(d) < .002) { room[key] = goal[key]; continue }
    room[key] += d * (1 - Math.exp(-dt * rate[key])); moving = true
  }
  room.tray = stage === 'wet' || stage === 'fixed' ? 1 : 0
  room.tools = stage === 'bench' || stage === 'load'
  room.paper = stage === 'print' ? 'print' : stage === 'fixed' ? 'fixed' : room.tray ? closeBy() && sharp ? 'sharp' : 'wet' : 'project'
  room.carry = sheet.shape(); room.sheet = sheet
  room.selected = motion.held?.tool ?? selected ?? -1
  if (room.ripple > .003) { room.time += dt; moving = true }
  return moving
}

// Close to a sheet in the developer, the part in sight is developed in full
// detail. Returns that part, from 0 to 1 across the sheet.
let sharp = false
function closeBy() {
  if (stage !== 'wet' || view.distance > .4 || sheet.held || !sheet.lying) return null
  const [mx, my] = sheet.middle(), w = size.width, h = size.height
  const at = [[0, 0], [w, 0], [0, h], [w, h]].map(p => ground(...p)), own = at.map(p => sheet.own(p[0] - mx, p[1] - my)), x = own.map(p => p[0] + .5), y = own.map(p => p[1] * engine.aspect + .5)
  const part = [Math.min(...x) - .004, Math.min(...y) - .004, Math.max(...x) + .004, Math.max(...y) + .004].map(v => limit(v, 0, 1))
  return part[2] > part[0] && part[3] > part[1] ? part : null
}

// ---- Handling ---------------------------------------------------------------
let drag = null, pointer = null
function toolAt(x, y) {
  // Of tools at one height, the last one lies on top.
  const order = motion.out.sort((a, b) => motion.tools[b].z - motion.tools[a].z || b - a)
  for (const i of order) {
    const t = motion.tools[i]
    if (t.z > eyeHeight() - .1) continue
    if (isCel(i)) {
      if (t.bend.some((v, k) => k < 9 && v > .001)) { if (celUnder(x, y, i)) return i }
      else if (edgeAt(x, y, i)) return i
      continue
    }
    const [px, py] = ground(x, y, t.z)
    const c = Math.cos(t.angle), s = Math.sin(t.angle), qx = px - t.x, qy = py - t.y
    const reach = view.distance / size.height * 6
    if (face(shapes[i].kind, c * qx + s * qy, c * qy - s * qx, t.scale, t.goal.neg) < reach) return i
  }
  return null
}
// What bends: the paper, or a cel. wide: how much larger than in its own
// measure, z: how high it lies.
const bends = on => on === null ? { ...motion.paper, aspect: settings.aspect, wide: 1, z: 0 } : { ...motion.tools[on], aspect: shapes[on].aspect, wide: shapes[on].width * motion.tools[on].scale }
const spotOn = (p, u, v) => {
  const [a, b, z] = deform(u, v, p.aspect, p.bend)
  const x = (a - .5) * p.wide, y = (b - .5) / p.aspect * p.wide, c = Math.cos(p.angle), s = Math.sin(p.angle)
  return [p.x + c * x - s * y, p.y + s * x + c * y, p.z + z * p.wide]
}
// Whether a bent cel is really under the pointer: where it is curled back, you
// reach what lies below.
function celUnder(x, y, on) {
  const p = bends(on), m = 14, at = Array.from({ length: (m + 1) ** 2 }, (_, i) => screen(spotOn(p, i % (m + 1) / m, Math.floor(i / (m + 1)) / m)))
  const inside = (a, b, c) => { const k = [[a, b], [b, c], [c, a]].map(([q, r]) => (r.x - q.x) * (y - q.y) - (r.y - q.y) * (x - q.x)); return k.every(v => v >= 0) || k.every(v => v <= 0) }
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const k = j * (m + 1) + i, [a, b, c, d] = [at[k], at[k + 1], at[k + m + 1], at[k + m + 2]]
    if (inside(a, b, c) || inside(c, b, d)) return true
  }
  return false
}
const paperAt = (x, y) => edgeAt(x, y, null)
// The cel whose edge could be pulled here, even just outside of it.
const celNear = (x, y, i) => isCel(i) ? i : i === null ? motion.out.filter(isCel).reverse().find(k => edgeAt(x, y, k)?.anchor) ?? null : null
// Where on the paper, or on the cel, the pointer is: an edge or corner to pull,
// or the middle.
function edgeAt(x, y, on) {
  const p = bends(on)
  if (on !== null && p.z > eyeHeight() - .1) return null
  // Corners and edges already in the air are caught where they are seen.
  let caught = null, best = 30
  anchors.forEach((a, i) => {
    if (p.bend[i] < .001 && (p.bend[8] < .001 || a[0] !== p.bend[9] || a[1] !== p.bend[10])) return
    const q = screen(spotOn(p, ...a)), d = Math.hypot(q.x - x, q.y - y)
    if (d < best) { best = d; caught = a }
  })
  if (caught) return { anchor: caught }
  const [gx, gy] = ground(x, y, p.z), c = Math.cos(p.angle), s = Math.sin(p.angle)
  const u = (c * (gx - p.x) + s * (gy - p.y)) / p.wide + .5, v = (c * (gy - p.y) - s * (gx - p.x)) / p.wide * p.aspect + .5
  const px = view.distance * .597 / size.height / p.wide, near = limit(px * 13, .008, .05)
  const du = Math.min(u, 1 - u), dv = Math.min(v, 1 - v) / p.aspect
  if (du < -px * 6 || dv < -px * 6) return null
  if (du > near && dv > near) return { sheet: true }
  const corner = du < near * 2.6 && dv < near * 2.6
  return { anchor: corner ? [Math.round(u), Math.round(v)] : du < dv ? [Math.round(u), .5] : [.5, Math.round(v)] }
}
const handling = () => stage === 'bench' && !busy
// The sheet can be carried between the trays once its light has been added up.
const carrying = () => stage === 'wet' && !busy && engine.idle
const onSheet = (x, y) => sheet.find(z => ground(x, y, z))
const aimSheet = () => sheet.aim(...ground(drag.x, drag.y, sheet.level))
function touched() { dirty = true }

canvas.onpointerdown = e => {
  if (drag || !scene) return
  const [x, y] = local(e), was = selected
  e.preventDefault(); document.activeElement?.blur()
  if (closeMenu() && e.button === 2 && !handling()) return
  // The right button on a tool opens its menu. Anywhere else it is your hand.
  if (e.button === 2 && handling()) {
    const i = toolAt(x, y)
    if (i !== null) { selected = i; openMenu(x, y, i); refresh(); return }
  }
  canvas.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, x, y, kind: 'orbit', from: [x, y], since: performance.now(), right: e.button === 2 }
  if (e.button === 1) drag.kind = 'pan'
  else if (carrying()) {
    const at = e.button === 0 && onSheet(x, y)
    if (at) {
      drag.kind = 'sheet'; sheet.grab(...at); aimSheet()
      // Both trays have to be in sight.
      if (viewName !== 'tray' || viewGoal.distance < fitTrays() * .97 || Math.abs(viewGoal.x - sheet.gap / 2) > .2) look('tray', 5)
      refresh()
    }
  }
  else if (handling()) {
    if (e.button === 2) {
      // Your own hand is never above your eyes.
      motion.tools[6].hover = Math.min(motion.tools[6].hover, Math.max(.05, eyeHeight() - .5))
      motion.reach(...ground(x, y, motion.tools[6].z)); hold(x, y)
    } else {
      const i = toolAt(x, y), on = celNear(x, y, i)
      const edge = i === null || on !== null ? edgeAt(x, y, on) : null, paper = i === null && edge
      if (on !== null && edge?.anchor) {
        selected = on; motion.grabEdge(edge.anchor, e.shiftKey, on); Object.assign(drag, { kind: 'edge', on, anchor: edge.anchor, sum: 0 })
      } else if (i !== null) {
        const t = motion.tools[i]
        selected = i; motion.grabTool(i, ...ground(x, y, t.z)); hold(x, y)
      } else if (paper?.sheet) { selected = null; drag.at = ground(x, y); motion.grabPaper(...drag.at); drag.kind = 'paper' }
      else if (paper) {
        selected = null
        motion.grabEdge(paper.anchor, e.shiftKey); Object.assign(drag, { kind: 'edge', on: null, anchor: paper.anchor, sum: 0 })
      } else selected = null
    }
  }
  if (selected !== was) refresh()
  canvas.style.cursor = drag.kind === 'sheet' || drag.kind === 'tool' || drag.kind === 'paper' || drag.kind === 'edge' ? 'grabbing' : 'move'
  touched()
}
canvas.onpointermove = e => {
  const [x, y] = local(e)
  pointer = [x, y]
  if (!drag) {
    if (scene && handling()) {
      const i = toolAt(x, y), on = celNear(x, y, i), p = on !== null ? edgeAt(x, y, on) ?? 'grab' : i !== null ? 'grab' : paperAt(x, y)
      canvas.style.cursor = !p ? '' : p === 'grab' || p.sheet ? 'grab' : 'pointer'
    } else canvas.style.cursor = scene && carrying() && onSheet(x, y) ? 'grab' : ''
    return
  }
  if (e.pointerId !== drag.id) return
  const dx = x - drag.x, dy = y - drag.y
  if (drag.kind === 'sheet') { /* follows in every step, also while the camera moves */ }
  else if (drag.kind === 'orbit') {
    viewGoal.yaw = limit(viewGoal.yaw - dx * .006, -2.4, 2.4); viewGoal.pitch = limit(viewGoal.pitch + dy * .005, .1, 1.553); viewRate = 18
  } else if (drag.kind === 'pan') {
    const a = ground(drag.x, drag.y), b = ground(x, y)
    viewGoal.x = limit(viewGoal.x + a[0] - b[0], -1.2, 1.2); viewGoal.y = limit(viewGoal.y + a[1] - b[1], -1.2, 1.2); viewRate = 18
  } else if (drag.kind === 'edge') {
    const p = bends(drag.on), a = ground(drag.x, drag.y, p.z), b = ground(x, y, p.z)
    const ax = 2 * drag.anchor[0] - 1, ay = 2 * drag.anchor[1] - 1, n = Math.hypot(ax, ay)
    const c = Math.cos(p.angle), s = Math.sin(p.angle), ix = (c * ax - s * ay) / n, iy = (s * ax + c * ay) / n
    const span = Math.abs(ax / n) + Math.abs(ay / n) / p.aspect
    drag.sum -= ((b[0] - a[0]) * ix + (b[1] - a[1]) * iy) / span / p.wide * (e.altKey ? .1 : 1) * 1.9
    motion.pull(drag.sum)
  } else {
    const k = e.altKey ? .1 : 1
    if (drag.kind === 'paper') { drag.at = slide(drag.at, 0, dx * k, dy * k); motion.point(...drag.at) }
    else { track(dx * k, dy * k) }
  }
  drag.x = x; drag.y = y
  touched()
}
// The point taken hold of stays under the pointer, also while the tool rises
// from the table. A height set by hand goes straight up instead, so that the
// shadow stays where it is; from then on the tool moves along with the pointer.
function hold(x, y) {
  Object.assign(drag, { kind: 'tool', at: [motion.held.x, motion.held.y], px: x, py: y, free: false })
  track(0, 0)
}
function track(dx, dy) {
  const i = motion.held?.tool, t = motion.tools[i]
  if (!t) return
  const z = t.z, line = (x, y) => {
    const r = scene.rayAt(view, pack(), x, y), steep = -r.d[2] / Math.hypot(...r.d) > .14 && r.o[2] - z > .12
    return { steep, x: r.d[0] / r.d[2], y: r.d[1] / r.d[2], p: steep ? ground(x, y, z) : null }
  }
  const q = motion.held, up = z - (q.z ?? z), a = line(drag.px, drag.py), b = line(drag.px += dx, drag.py += dy)
  let [x, y] = drag.at
  x += (q.dx ?? 0) * up; y += (q.dy ?? 0) * up
  // Level with the eye no point of the bench lies under the pointer.
  if (a.steep && b.steep) { x += b.p[0] - a.p[0]; y += b.p[1] - a.p[1] }
  else { [x, y] = slide([x, y], z, dx, dy); drag.free = true }
  const [side, back, front] = motion.range(i, t.scale)
  drag.at = [limit(x, -side - .3, side + .3), limit(y, back - .3, front + .3)]
  if (drag.free) motion.point(...drag.at, z)
  else motion.point(...drag.at, z, b.x, b.y, !!paperAt(drag.px, drag.py))
}
// Pointer travel becomes travel over the bench at the depth of the thing held.
// Up is always away from you, even when a tool is level with the eye or above
// it, where meeting the pointer's ray with the tool's plane would run wild.
function slide([x, y], z, dx, dy) {
  const [ex, ey, ez] = scene.rayAt(view, pack(), 0, 0).o, s = Math.sin(view.yaw), c = Math.cos(view.yaw), p = Math.cos(view.pitch)
  const depth = Math.max(.25, (ex - x) * s * p + (ey - y) * c * p + (ez - z) * Math.sin(view.pitch)), k = depth * .597 / size.height
  const slope = Math.max(.35, (ez - z) / Math.hypot(ex - x, ey - y, ez - z))
  return [x + (dx * c + dy * s / slope) * k, y + (dy * c / slope - dx * s) * k]
}
function drop() {
  if (!drag) return
  const paper = drag.kind === 'paper' || drag.kind === 'sheet'
  sheet.release()
  if (motion.held) motion.release(drag.kind === 'tool' && !drag.free ? ground(drag.px, drag.py) : undefined)
  // A short click with the right button asks what can be done here.
  if (drag.right && handling() && !run && !waiting && performance.now() - drag.since < 260 && Math.hypot(drag.x - drag.from[0], drag.y - drag.from[1]) < 4) openMenu(...drag.from, null)
  drag = null; canvas.style.cursor = ''
  if (paper) refresh()
  frameHeight(); touched()
}
canvas.onpointerup = canvas.onlostpointercapture = drop
canvas.oncontextmenu = e => e.preventDefault()
canvas.ondblclick = e => {
  if (!handling()) return
  const i = toolAt(...local(e))
  if (isCel(i)) { selected = i; if (celOwn(i) || motion.tools[i].lift.some(v => v > 0) || run || waiting) { motion.flatten(i); touched() } else pickFor(i) }
  if (i !== null) return
  if (paperAt(...local(e))) { motion.flatten(); touched() }
}
canvas.addEventListener('wheel', e => {
  e.preventDefault()
  if (!scene) return
  const n = -limit(e.deltaMode ? e.deltaY / 3 : e.deltaY / 100 || e.deltaX / 100, -3, 3), [x, y] = local(e)
  if (drag?.kind === 'sheet') { sheet.lift(n * .02); touched(); return }
  const i = handling() ? motion.held?.tool ?? (drag ? null : toolAt(x, y)) : null
  if (i !== null) {
    selected = i
    const t = motion.tools[i]
    if (e.altKey) motion.rotate(i, n * .07)
    else if (e.shiftKey || drag && !e.ctrlKey && !e.metaKey) { if (drag?.kind === 'tool') { drag.free = true; track(0, 0) } motion.setHeight(i, Math.min(t.height, motion.ceiling) + n * (.02 + t.height * .05)); frameHeight() }
    else { motion.resize(i, Math.exp(n * .09)); frameHeight() }
  } else if (!drag) {
    // Move toward the point under the cursor.
    const d = limit(viewGoal.distance * Math.exp(-n * (viewGoal.distance < .5 ? .2 : .13)), stage === 'bench' ? .003 : 4e-5, 9), k = 1 - d / viewGoal.distance, [gx, gy] = ground(x, y)
    viewGoal.x += (limit(gx, -1.4, 1.4) - viewGoal.x) * k; viewGoal.y += (limit(gy, -1.2, 1.4) - viewGoal.y) * k
    viewGoal.z *= Math.min(1, 1 - k * .8); viewGoal.distance = d; near = null; viewRate = 13
  }
  touched()
}, { passive: false })
// ---- What a tool can do -------------------------------------------------------
// Opened with the right button, or with the button next to the height.
const swaps = { burn: ['Disc', 'Only the hole’s shape stops the light'], gradient: ['Turned round', 'Its dark and its clear end change places'] }
let menuFor
const rowsOf = list => list.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')
function openMenu(x, y, i) {
  const menu = $('menu'), t = i === null ? null : motion.tools[i], shape = shapes[i], masks = t && shape.id !== 'hand' && !shape.film
  menuFor = i
  $('menuTitle').textContent = t ? shape.label : 'On the bench'
  $('menuMask').hidden = !masks; $('menuCel').hidden = !isCel(i)
  const fixed = !!run || !!waiting
  if (isCel(i)) {
    const { name } = cels[shapes[i].cel]
    $('celName').textContent = name || 'It is clear. Choose any picture, or drop one on it'; $('celOff').hidden = !name; $('celLogo').hidden = name === logoName; $('celTurn').disabled = !name
    $('celTurnNote').textContent = isSlide('film') && settings.color ? 'For paper from slides, leave it off' : 'The print shows its own colors'; showTurn(i)
    $('celPick').disabled = $('celLogo').disabled = $('celOff').disabled = fixed
  }
  $('another').hidden = !t || shape.id === 'hand'
  $('another').disabled = fixed || !t || motion.roomFor(i) < 0
  $('another').textContent = t && motion.roomFor(i) < 0 ? 'No room for another' : 'Add another'
  $('putBack').textContent = t && motion.extra(i) ? 'Take it away' : 'Put it back'; $('putBack').disabled = !!t && motion.extra(i) && fixed
  if (masks) {
    const [name, text] = swaps[shape.id] ?? ['Negative', 'Light passes only through its shape']
    $('negative').textContent = name; $('negativeNote').textContent = text; showMenu()
  }
  $('menuKeys').innerHTML = rowsOf(t
    ? [['Drag', 'Move it'], ['Wheel', 'Size'], ['Shift + wheel', 'Height'], ['Alt + wheel', 'Turn it'], ...isCel(i) ? [['Pull an edge', 'Curl it'], ['Double-click', 'Lay it flat']] : []]
    : [['Right button', 'Hold it to shade with your hand'], ['Right-click a tool', 'Its negative, a soft edge, or another like it'], ['Drag', 'Move a tool or the paper'], ['Pull an edge', 'Curl the paper'], ['Double-click', 'Lay it flat'], ['Wheel', 'Come closer']])
  $('putBack').hidden = !t
  menu.hidden = false
  menu.style.transform = `translate(${limit(x + 12, 6, Math.max(6, size.width - menu.offsetWidth - 6))}px,${limit(y - 14, 6, Math.max(6, size.height - menu.offsetHeight - 6))}px)`
}
function showMenu() {
  const g = motion.tools[menuFor].goal
  $('negative').setAttribute('aria-pressed', !!g.neg); $('soft').value = g.soft * 100
  $('softSize').textContent = g.soft ? (2 * 250 * feather(shapes[menuFor].kind, g.soft, g.scale)).toFixed(1) + ' mm' : 'Sharp'
}
const showTurn = i => $('celTurn').setAttribute('aria-pressed', !!motion.tools[i].goal.neg)
function closeMenu() { const open = !$('menu').hidden; $('menu').hidden = true; return open }
$('negative').onclick = () => { motion.invert(menuFor, !motion.tools[menuFor].goal.neg); showMenu(); touched() }
$('soft').oninput = e => { motion.soften(menuFor, e.target.value / 100); showMenu(); touched() }
$('putBack').onclick = async () => {
  const i = menuFor
  closeMenu()
  if (!motion.extra(i)) motion.putBack(i)
  else if (!isCel(i)) motion.remove(i)
  else if (await mayLose(i, 'Take this cel away?', 'Take it away')) await removeCel(i)
  else return
  selected = null; refresh(); touched()
}
// Another one like tool i. A cel brings its picture along.
function addTo(i) {
  if (run || waiting || i === null) return
  const to = motion.add(i)
  if (to < 0) return
  if (isCel(to)) { cels[shapes[to].cel] = { ...cels[shapes[i].cel] }; engine.copyCel(i, to); keepCel(to) }
  selected = to; refresh(); touched()
}
$('another').onclick = () => { const i = menuFor; closeMenu(); addTo(i) }
$('menu').oncontextmenu = e => e.preventDefault()
$('more').onclick = () => { if (closeMenu()) return; const r = $('more').getBoundingClientRect(), o = canvas.getBoundingClientRect(); openMenu(r.right - o.left, r.top - o.top, selected) }

const chip = $('height')
chip.onpointerdown = e => { chip.setPointerCapture(e.pointerId); chip.held = e.clientY; e.preventDefault() }
chip.onpointermove = e => {
  if (chip.held == null || selected === null) return
  motion.setHeight(selected, motion.tools[selected].height + (chip.held - e.clientY) * view.distance * .597 / size.height / Math.max(.35, Math.cos(view.pitch)) * (e.altKey ? .1 : 1))
  chip.held = e.clientY; frameHeight(); touched()
}
chip.onlostpointercapture = () => { chip.held = null }

// ---- Dials ------------------------------------------------------------------
const mm = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + ' mm'
dial($('focus'), { label: 'Focus', min: -1, max: 1, value: 0, format: v => mm(lensShift($('format').value, v)), change: v => { motion.setOptics({ focus: v }); touched() } })
dial($('zoom'), { label: 'Enlarge', min: .5, max: 2.5, value: .93, format: v => v.toFixed(2) + '×', change: v => { motion.setOptics({ zoom: v }); touched() } })
const fstops = [4, 5.6, 8, 11, 16, 22]
const fstop = v => fstops[v] ?? Number((4 * 2 ** (v / 2)).toFixed(1))
dial($('aperture'), { label: 'Lens', min: 0, max: 5, value: 2, stops: [0, 1, 2, 3, 4, 5], marks: fstops, format: v => 'f/' + fstop(v), change: v => { motion.setOptics({ stop: v }); touched() } })
const pad = colorPad($('pad'), (x, y) => { motion.setOptics({ warm: x, tint: y }); touched() })
$('controls').onclick = () => { const on = $('panel').classList.toggle('open'); $('controls').setAttribute('aria-pressed', on) }
$('neutral').onclick = () => pad.set(0, 0)
let hue = { warm: 0, tint: 0 }
function filter(draft = false) {
  hue = motion.pose()
  const cc = engine.filter(hue, $('carrier').value === 'filed', draft)
  $('pack').innerHTML = ['C', 'M', 'Y'].map((c, i) => `<span>${c} ${cc[i].toFixed(1)}</span>`).join('')
  dirty = true
}

// ---- Sheet, timer and baths -------------------------------------------------
function refresh() {
  document.body.dataset.stage = stage
  const onBench = stage === 'bench'
  $('wait').hidden = !busy
  $('panel').inert = busy
  // Whatever a hand can turn stays free under the lamp. Film, carrier and paper
  // cannot be changed there.
  const lamp = !!run || !!waiting
  $('materials').disabled = $('gradeSet').disabled = lamp
  $('open').disabled = $('lake').disabled = busy || lamp || stage === 'wet' || stage === 'fixed'; $('lake').hidden = !photo || !!photo.sample
  // An exposed sheet stays what it is. Another negative may follow on it.
  for (const id of ['stock', 'paper']) { $(id).disabled = total > 0; $(id).title = total ? 'Start a new sheet to change this' : '' }
  $('tones').disabled = !photo?.encoded
  $('filename').textContent = $('filename').title = photo?.name ?? ''
  document.querySelectorAll('.color').forEach(l => l.hidden = !settings.color)
  $('head').hidden = !settings.color; $('gradeSet').hidden = settings.color
  $('timer').hidden = $('delayRow').hidden = !onBench; $('bath').hidden = stage !== 'wet' && stage !== 'fixed'
  $('next').hidden = !onBench || !total; $('next').disabled = lamp
  $('discard').hidden = !(onBench && total > 0) && stage !== 'print'
  $('discard').disabled = lamp
  $('turn').hidden = !onBench && stage !== 'print'; $('turn').lastElementChild.textContent = onBench ? 'Turn sheet' : 'Turn print'
  const p = $('primary')
  p.disabled = busy || stage === 'wet' && sheet.tray === 1 && !sheet.held || (stage === 'fixed' && fixing < 1)
  const [icon, label] = onBench ? waiting ? ['stop', 'Cancel'] : run ? ['pause', 'Pause'] : ['expose', remaining ? 'Resume' : total ? 'Expose again' : 'Expose']
    : stage === 'wet' ? ['dip', 'Move to stop bath'] : stage === 'fixed' ? ['light', 'Lights on'] : ['save', 'Save PNG']
  p.querySelector('use').setAttribute('href', '#i-' + icon); p.querySelector('span').textContent = label
  $('speed').hidden = stage !== 'wet'
  $('time').disabled = $('delay').disabled = lamp
  if (!run) $('time').value = (remaining || timer).toFixed(2)
  $('focusLight').setAttribute('aria-pressed', focusLight && !waiting); $('focusLight').disabled = !!waiting
  if (!busy) about()
  document.body.classList.toggle('lit', !!run)
  $('hint').textContent = busy ? '' : onBench ? waiting ? 'The enlarger is dark until the lamp comes on. Take hold of a tool or the paper' : run ? 'Exposing. Turn any dial, shade with a tool, or hold the right button for your hand'
    : isCel(selected) ? celOwn(selected) ? 'Pull an edge or corner to curl the cel. Right-click for its picture, its negative or another cel' : 'Double-click the cel to choose a picture for it, or drop one on it. Pull an edge to curl it'
    : shapes[selected]?.film ? 'It passes only its own color. The wheel makes it larger, up to the whole sheet. Right-click for another one'
    : selected !== null && selected !== 6 ? `Right-click the ${shapes[selected].label.toLowerCase()} for its negative, a soft edge or another one`
    : total ? 'The image is latent. Expose again, also through another negative, or develop' : focusLight ? 'Focus light. The paper is safe until you expose' : 'Safelight'
    : stage === 'wet' ? $('hint').textContent : stage === 'fixed' ? 'Red light hides the colors. Turn on the lights' : 'Kept in Prints'
  $('info').textContent = total ? `Exposed ${total.toFixed(2)} s` : engine ? `${engine.width} × ${engine.height}` : ''
  dirty = true
}
// What the film and paper in use are like.
async function about() {
  const mono = !settings.color, f = $('film'), p = $('paper'), open = $('about').getAttribute('aria-expanded') === 'true'
  $('aboutFilm').textContent = mono ? notes.mono[1] : notes[f.value][1]
  $('aboutPaper').textContent = mono ? '' : notes[p.value][1]
  $('card').hidden = !open
  const stocks = engine?.negative.stocks
  if (!open || !stocks) return
  if (mono) { $('card').innerHTML = describeMono($('grade').value, engine.negative.look().grain); return }
  const keys = [f.value, p.value], raw = await Promise.all(keys.map(profile))
  if (keys[0] === f.value && keys[1] === p.value) $('card').innerHTML = [f, p].map((s, i) => describe(keys[i], s.selectedOptions[0].text, raw[i], i ? stocks.paper : stocks.film, engine.negative.look().grain)).join('')
}
$('about').onclick = () => { $('about').setAttribute('aria-expanded', $('about').getAttribute('aria-expanded') !== 'true'); about() }
function setTime(t) { timer = limit(Math.round((Number(t) || timer) * 100) / 100, .05, 99.99); remaining = 0; refresh() }
// Tenths of a second; hundredths with Shift.
const adjust = (n, fine) => { if (!run && !waiting) setTime((Number($('time').value) || timer) + n * (fine ? .01 : .1)) }
$('time').onchange = e => setTime(e.target.value)
$('time').onfocus = e => e.target.select()
$('time').onkeydown = e => {
  if (e.key === 'Enter') e.target.blur()
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { adjust(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey); e.preventDefault() }
}
$('timer').addEventListener('wheel', e => { e.preventDefault(); adjust(-Math.sign(e.deltaY || e.deltaX), e.shiftKey) }, { passive: false })
for (const [id, n] of [['plus', 1], ['minus', -1]]) {
  // Hold to keep counting, faster after a second and a half.
  const b = $(id)
  let hold = 0
  const end = () => clearTimeout(hold)
  b.onpointerdown = e => {
    if (e.button) return
    b.setPointerCapture(e.pointerId); end(); adjust(n, e.shiftKey)
    let count = 0
    const again = () => { adjust(n * (++count > 15 && !e.shiftKey ? 5 : 1), e.shiftKey); hold = setTimeout(again, 80) }
    hold = setTimeout(again, 380)
  }
  b.onlostpointercapture = b.onpointercancel = end
  b.onclick = e => { if (!e.detail) adjust(n, e.shiftKey) } // from the keyboard
}

function newSheet() {
  engine.clear(); pending = []; layers = []; traces = []; room.grain = null; sheet.lay(engine.aspect); total = remaining = progress = fixing = 0; png = stored = null; waiting = null
  motion.clearPaper(); stage = 'bench'; look('work', 5); refresh()
}
// The lamp waits a moment after the button, time to take hold of a tool.
function start(seconds) {
  const delay = Number($('delay').value)
  if (delay) waiting = { until: clock + delay * 1000, seconds }
  else light(seconds)
  refresh()
}
function light(seconds) {
  waiting = null; layers.push({ name: photo.name, film: $('film').selectedOptions[0].text })
  run = new Exposure(clock, seconds, state()); refresh()
}
function stop() {
  if (waiting) { waiting = null; refresh() }
  if (!run) return
  run.sample(clock, state()); keep()
  total += run.seconds; remaining = Math.max(0, (run.end - run.last) / 1000)
  if (remaining < .005) remaining = 0
  run = null; refresh()
}
let most = 0
const dueAt = .7 // share of the development after which the way to the stop bath lights up
let blank = false // the tray shows this sheet, not the last one
async function develop() {
  if (!await sure('Develop this sheet?', 'After this no more light can be added to it.', 'Develop', 'Keep exposing') || stage !== 'bench' || run || waiting || busy) return
  // It goes into the trays just as it lies, to the nearest quarter turn.
  const quarter = (Math.round(motion.paper.angle / (Math.PI / 2)) % 4 + 4) % 4
  stage = 'wet'; sharp = false; progress = soaked = 0; dips = []; blank = false; sheet.lay(engine.aspect, quarter); look('tray', 4)
  selected = null; $('hint').textContent = ''; refresh(); addUp()
}
// Nothing else needs the GPU now, so do not wait for the next picture. This
// also goes on while the page is in the background.
async function addUp() {
  while (pending.length) engine.expose(...pending.shift())
  engine.commit()
  // The grain which the lens has put on this sheet.
  room.grain = engine.grain(traces, state())
  while (stage === 'wet' && !engine.idle) { engine.work(45); await engine.device.queue.onSubmittedWorkDone() }
}
function finish() {
  if (drag?.kind === 'sheet') drop()
  stage = 'fixed'; fixing = 0; engine.develop(state(), true)
  if (view.distance > .5) look('stop', 3)
  refresh()
}
// Take what the timer has collected, and note which part of the film each part
// of the sheet saw, and how sharply.
function keep() {
  const t = traces[layers.length - 1] ??= newTrace(engine.negative.look().seed)
  for (const step of run.take()) {
    pending.push(step)
    engine.note(t, { ...between(step[0], step[1], .5), aspect: settings.aspect, frame: settings.frame, format: settings.format }, step[2])
  }
}
function lightsOn() {
  // The dry print lies on the bench again, just where you are looking.
  view.x -= sheet.gap; stage = 'print'
  hung = { quarter: sheet.quarter, angle: sheet.quarter * Math.PI / 2, goal: sheet.quarter * Math.PI / 2, speed: 0 }
  if (view.distance > .5) look('print', 4); else viewGoal.x -= sheet.gap
  refresh()
  const each = key => [...new Set(layers.map(l => l[key]))].join(' + ')
  const meta = { name: each('name'), seconds: total, color: settings.color, aperture: fstop(motion.aim.stop), grain: room.grain, grade: settings.grade,
    film: each('film'), paper: $('paper').selectedOptions[0].text, width: engine.width, height: engine.height, pack: engine.pack, turn: hung.quarter }
  $('saved').textContent = 'Saving'
  png = engine.exportPNG()
  stored = png.then(blob => archive(blob, { ...meta, turn: hung.quarter })).then(m => { $('saved').textContent = ''; return m })
  stored.catch(error => { console.error(error); $('saved').textContent = ''; notice('This print was not stored', 'Use Save PNG to keep it. Browser storage may be full or unavailable.') })
}
$('primary').onclick = async () => {
  if (busy) return
  if (stage === 'bench') run || waiting ? stop() : start(remaining || timer)
  else if (stage === 'wet') { if (engine.idle) { sheet.carry(1); look('tray', 5); refresh() } }
  else if (stage === 'fixed') lightsOn()
  else if (stage === 'print') {
    const file = png, way = hung.quarter
    $('primary').disabled = true; $('hint').textContent = 'Writing the file'
    try { download(await oriented(await file, way), 'Hikinobashi-print') }
    catch (error) { console.error(error); notice('This print could not be written', error.message || String(error)) }
    finally { refresh() }
  }
}
// On the easel the sheet turns under the picture. A finished print turns as it is.
$('turn').onclick = () => {
  if (stage === 'bench') { motion.turnPaper(); touched(); return }
  if (stage !== 'print') return
  hung.quarter = (hung.quarter + 1) % 4; hung.goal += Math.PI / 2
  const way = hung.quarter, now = stored
  now?.then(m => { if (stored === now && m.turn !== way) { m.turn = way; turnPrint(m.id, way) } }).catch(() => {})
  look('print', 5); touched()
}
$('next').onclick = develop
$('discard').onclick = async () => { if (stage === 'print' || await sure('Take a new sheet?', 'The light on this one is lost.', 'New sheet')) newSheet() }
$('delay').value = localStorage.getItem('delay') ?? '2'
$('delay').onchange = e => localStorage.setItem('delay', e.target.value)
$('focusLight').onclick = () => { focusLight = !focusLight; refresh() }

window.addEventListener('keydown', e => {
  if (busy || e.ctrlKey || e.metaKey || e.target.closest('input,select,dialog') || document.querySelector('dialog[open]')) return
  const digit = { Digit1: 'bench', Digit2: 'work', Digit3: 'top', Digit4: 'grain' }[e.code]
  if (e.key === 'Escape' && closeMenu()) { e.preventDefault(); return }
  if (digit) look(digit)
  else if (e.code === 'KeyN' && handling() && isCel(selected)) turnCel(selected, !motion.tools[selected].goal.neg)
  else if (e.code === 'KeyD' && handling() && !e.repeat) { closeMenu(); addTo(selected) }
  else if (e.code === 'KeyN' && handling() && selected !== null && selected !== 6 && !shapes[selected].film) { motion.invert(selected, !motion.tools[selected].goal.neg); if (!$('menu').hidden) showMenu(); touched() }
  else if ((e.key === 'ContextMenu' || e.key === 'F10' && e.shiftKey) && handling()) { if (!closeMenu()) { const t = motion.tools[selected ?? 0], a = selected === null ? { x: size.width / 2, y: size.height / 2 } : screen([t.x, t.y, t.z]); openMenu(a.x, a.y, selected) } }
  else if (e.code === 'KeyF') look(stage === 'bench' ? viewName : stage === 'print' ? 'print' : stage === 'fixed' ? 'stop' : 'tray')
  else if (e.code === 'KeyL' && stage === 'bench') $('focusLight').click()
  else if (e.code === 'KeyR' && !$('turn').hidden) $('turn').click()
  else if (e.code === 'Space' && !e.repeat && stage === 'bench') $('primary').click()
  else if (e.key.startsWith('Arrow') && handling()) {
    const k = (e.shiftKey ? 2 : .25) / 250, dx = k * ((e.key === 'ArrowRight') - (e.key === 'ArrowLeft')), dy = k * ((e.key === 'ArrowDown') - (e.key === 'ArrowUp'))
    if (selected !== null) motion.nudgeTool(selected, dx, dy); else motion.nudgePaper(dx, dy)
    touched()
  } else return
  e.preventDefault()
})
// Leaving the window lets go of what you hold. The lamp keeps burning until its
// time is up, as on a real timer.
const suspend = () => drop()
window.addEventListener('blur', suspend)
document.addEventListener('visibilitychange', () => { if (document.hidden) suspend() })

// ---- Negative and materials ---------------------------------------------------
async function prepare(message, job) {
  busy = true; $('wait').textContent = message; refresh()
  // Let the message paint before the GPU gets busy.
  await new Promise(r => setTimeout(r, 40))
  try {
    while (pending.length) engine.expose(...pending.shift())
    await job(); filter(); return true
  } catch (error) { console.error(error); notice('That did not work', error.message || String(error)); return false } finally { busy = false; refresh() }
}
const wrong = 'Choose a JPEG, PNG, WebP, AVIF or Radiance HDR image.'
// Read a photograph and judge its tones. This needs no GPU, so the next one is
// read while the last one is added.
async function decode(source) {
  const input = await source.read(), encoded = !input.linear && !input.texture
  const long = Math.max(input.width, input.height), ratio = 4096 / long
  const dims = { width: Math.max(8, Math.round(input.width * ratio)), height: Math.max(8, Math.round(input.height * ratio)) }
  let next = input
  // Keep native pixels; only sources beyond 8192 px are reduced here. Clear
  // parts of a picture are white, like paper.
  if (encoded && (long > 8192 || !source.solid)) {
    const k = Math.min(1, 8192 / long)
    next = new OffscreenCanvas(Math.max(1, Math.round(input.width * k)), Math.max(1, Math.round(input.height * k)))
    const c = next.getContext('2d')
    c.fillStyle = '#fff'; c.fillRect(0, 0, next.width, next.height); c.imageSmoothingQuality = 'high'
    c.drawImage(input, 0, 0, next.width, next.height); input.close?.()
  }
  const tone = $('tones').value === 'auto' && encoded ? readStrength(next) : Number($('tones').value) || 0
  return { source, image: next, dims, encoded, tone }
}
// How a photograph is cleaned, or given detail, before it meets the film.
const clean = p => p.encoded && ($('clean').value !== 'off' || $('detail').value === 'on') ? { key: p.source.read, strength: $('clean').value, detail: $('detail').value === 'on',
  slice: 30, wait: null, progress: v => { $('wait').textContent = `Preparing ${p.source.name}, ${Math.round(v * 100)}%` } } : null
const shotOf = p => ({ name: p.source.name, read: p.source.read, solid: p.source.solid, encoded: p.encoded, sample: p.source.sample, file: p.source.file })
const lake = { name: 'Lake at first light', sample: true, read: () => sample(engine.kit) }
const fileSource = file => ({ name: file.name, file, solid: /jpe?g$/i.test(file.type),
  read: async () => /\.hdr$/i.test(file.name) ? decodeHDR(await file.arrayBuffer()) : createImageBitmap(file) })
// Keep this film for the next visit, behind whatever you do. The sample needs
// only its setup.
const choices = ['film', 'paper', 'format', 'stock', 'grade', 'tones']
let keeping = 0
async function store(changed = true) {
  const mine = changed ? ++keeping : keeping
  const setup = () => Object.fromEntries(choices.map(id => [id, $(id).value]))
  try {
    if (!changed) { await remember(setup()); return }
    const { read, ...kept } = photo
    if (kept.sample) { await remember(setup(), null); return }
    const free = async () => { do await new Promise(r => setTimeout(r, 60)); while (run || waiting || busy || drag) }
    const film = await engine.negative.keep(free)
    if (film && mine === keeping) await remember(setup(), { ...film, photo: kept })
  } catch (error) { console.warn('This film is not kept for next time.', error) }
}
// Put this photograph in the enlarger instead of the last one. The sheet stays
// as it is, with the light it has seen, so the next exposure adds to it.
async function load(source) {
  let next
  const ok = await prepare('Preparing the negative', async () => {
    const p = await decode(source).catch(error => { console.error(error); throw Error(`${source.name} could not be opened. ${wrong}`) })
    try { await engine.load(p.image, p.dims, { ...options(), tone: p.tone, clean: clean(p) }) } finally { p.image.close?.() }
    next = shotOf(p)
  })
  if (ok) changed(next)
}
function changed(next, keep = true) {
  photo = next; settings = { ...settings, frame: engine.negative.aspect }
  if (keep) store()
  // A finished print makes room for a new sheet.
  if (stage === 'bench') { remaining = 0; refresh() } else newSheet()
}
const reload = () => load(photo)
function mayChange() {
  if (busy || run || waiting) return false
  if (stage === 'wet' || stage === 'fixed') { notice('A sheet is in the baths', 'Finish this print first. Then change the negative.'); return false }
  return true
}
function put(files) { if (files.length && mayChange()) load(fileSource(files[0])) }
// A picture from the clipboard is easily pasted by mistake, so it is shown first.
async function paste(file) {
  if (document.querySelector('dialog[open]') || !mayChange()) return
  // Browsers call every copied picture image.png.
  if (/^(image\.\w+)?$/i.test(file.name)) file = new File([file], 'Pasted picture', { type: file.type })
  const url = URL.createObjectURL(file), look = new Image()
  try {
    look.src = url
    const seen = await look.decode().then(() => true, () => false)
    if (document.querySelector('dialog[open]')) return
    if (!seen && !/\.hdr$/i.test(file.name)) { notice('That did not work', `${file.name} could not be opened. ${wrong}`); return }
    const size = seen ? ` · ${look.naturalWidth} × ${look.naturalHeight}` : ''
    if (isCel(selected) && seen) {
      const slot = selected, { name: celName } = cels[shapes[slot].cel]
      if (await sure('Put this on the cel?', `${file.name}${size}. ${celName ? `It takes the place of ${celName}.` : 'The cel is clear now.'}`, 'Put it on the cel', 'Cancel', url)) await setCel(slot, file)
      return
    }
    const then = stage === 'print' ? 'A new sheet is laid out for it.' : total ? 'The sheet stays, with the light it has seen.' : `It takes the place of ${photo?.name ?? 'the last one'}.`
    if (await sure('Make this the negative?', `${file.name}${size}. ${then}`, 'Make negative', 'Cancel', seen ? url : '') && mayChange()) await load(fileSource(file))
  } finally { URL.revokeObjectURL(url) }
}
$('open').onclick = () => $('file').click()
$('lake').onclick = () => load(lake)
$('file').onchange = e => { const files = [...e.target.files]; e.target.value = ''; put(files) }
// Anywhere on the page. The browser would otherwise leave it for the photo.
window.ondragover = e => e.preventDefault()
window.addEventListener('paste', e => {
  const file = [...e.clipboardData?.files ?? []].find(f => /^image\//.test(f.type) || /\.hdr$/i.test(f.name))
  if (file) { e.preventDefault(); paste(file) }
})
window.ondrop = e => {
  e.preventDefault()
  const files = [...e.dataTransfer.files]
  const on = files.length && scene && handling() && e.target === canvas ? toolAt(...local(e)) : null
  if (isCel(on)) setCel(on, files[0]); else put(files)
}
// Slides print on reversal paper, negatives on the others. Changing one side
// brings back the last matching choice on the other.
const isSlide = id => Number(/slide/i.test($(id).selectedOptions[0].parentNode.label))
const chosen = { film: ['kodak_portra_400', 'fujifilm_provia_100f'], paper: ['kodak_portra_endura', 'kodak_radiance_iii'] }
function match(id) {
  const other = id === 'film' ? 'paper' : 'film', kind = isSlide(id)
  if (!total && isSlide(other) !== kind) $(other).value = chosen[other][kind]
  for (const s of ['film', 'paper']) chosen[s][isSlide(s)] = $(s).value
}
for (const id of ['film', 'paper', 'format']) $(id).onchange = async () => {
  const old = settings.format
  if (id !== 'format') match(id)
  settings = { ...settings, format: $('format').value }
  if (await prepare('Developing the film', () => engine.restock(options()))) store(false)
  else settings = { ...settings, format: old }
}
$('tones').onchange = reload
for (const id of ['clean', 'detail']) {
  $(id).value = localStorage.getItem('photo ' + id) ?? 'off'
  $(id).onchange = () => { localStorage.setItem('photo ' + id, $(id).value); if (photo?.encoded) reload() }
}
$('grain').value = localStorage.getItem('grain') ?? 'own'
$('grain').onchange = () => { localStorage.setItem('grain', $('grain').value); prepare('Developing the film', () => engine.restock(options())) }
$('carrier').onchange = () => filter()
$('stock').onchange = () => {
  settings = { ...settings, color: $('stock').value === 'color' }
  store(false)
  // Black and white paper is for negatives.
  if (!settings.color && isSlide('film')) { $('film').value = chosen.film[0]; $('film').onchange() }
  refresh()
}
$('grade').onchange = () => { settings = { ...settings, grade: Number($('grade').value) }; about(); touched(); store(false) }

// ---- The picture on the cel ----------------------------------------------------
// Any picture. Clear parts stay clear. It is kept in this browser like the film.
async function celPicture(file) {
  const plain = { premultiplyAlpha: 'none' }, full = await createImageBitmap(file, plain), k = 4096 / Math.max(full.width, full.height)
  if (k >= 1) return full
  try { return await createImageBitmap(full, { ...plain, resizeWidth: Math.round(full.width * k), resizeHeight: Math.round(full.height * k), resizeQuality: 'high' }) } finally { full.close() }
}
// Each cel in use, by its number: the name of its picture, '' when it is clear,
// and the file unless it is the sample.
const logoName = 'Sample picture', cels = celSlots.map(() => ({ name: '', file: null }))
const celOwn = i => !!cels[shapes[i].cel].file
const keepCel = i => {
  const { name, file } = cels[shapes[i].cel]
  return rememberCel(shapes[i].cel, motion.tools[i].away ? null : { ...file ? { file, name } : { clear: !name }, negative: !!motion.tools[i].goal.neg }).catch(error => console.warn('The cel is not kept for next time.', error))
}
// Whether the picture on cel i may go. Another cel may still carry it.
const mayLose = async (i, title, go) => !celOwn(i) || cels.some((c, n) => n !== shapes[i].cel && c.file === cels[shapes[i].cel].file)
  || sure(title, `${cels[shapes[i].cel].name} is no longer kept here. Your own file stays where it is.`, go, 'Keep it')
function turnCel(i, on) {
  if (!cels[shapes[i].cel].name) return
  engine.turnCel(i); motion.invert(i, on); showTurn(i); touched(); keepCel(i)
}
$('celTurn').onclick = () => turnCel(menuFor, !motion.tools[menuFor].goal.neg)
// file: a picture, logoName, or null for a clear cel.
async function setCel(i, file) {
  if (busy || run || waiting) return
  const ok = await prepare(file ? 'Laying the picture on the cel' : 'Clearing the cel', async () => {
    const image = file === logoName ? await logo() : file && await celPicture(file).catch(error => { console.error(error); throw Error(`${file.name} could not be opened. Choose a JPEG, PNG, WebP or AVIF image.`) })
    try { await engine.setCel(i, image) } finally { image?.close() }
  })
  if (!ok) return
  cels[shapes[i].cel] = file === logoName ? { name: logoName, file: null } : { name: file?.name ?? '', file: file ?? null }
  if (!file) motion.invert(i, false)
  else if (motion.tools[i].goal.neg) engine.turnCel(i)
  refresh(); touched(); keepCel(i)
}
async function removeCel(i) {
  motion.remove(i); cels[shapes[i].cel] = { name: '', file: null }
  keepCel(i); await engine.setCel(i, null)
}
let pickedFor = celAt
const pickFor = i => { pickedFor = i; $('celFile').click() }
$('celPick').onclick = () => { closeMenu(); pickFor(menuFor) }
$('celFile').onchange = e => { const [file] = e.target.files; e.target.value = ''; if (file) setCel(pickedFor, file) }
$('celLogo').onclick = async () => { const i = menuFor; closeMenu(); if (await mayLose(i, 'Put the sample on the cel?', 'Put on the sample')) setCel(i, logoName) }
$('celOff').onclick = async () => { const i = menuFor; closeMenu(); if (await mayLose(i, 'Take the picture off the cel?', 'Take it off')) setCel(i, null) }

// ---- Frame loop ----------------------------------------------------------------
let effort = 4, inFlight = 0, spare = 13 // ms of GPU time per picture
function integrate(calm) {
  while (pending.length) engine.expose(...pending.shift())
  if (!run) engine.commit()
  spare = calm ? 30 : 13
  if (engine.idle || inFlight > 1 || stage === 'wet') return
  engine.work(Math.min(effort, calm ? 40 : 8))
}
// Give the integral whatever the picture leaves over on this machine now.
function watch(sent) {
  inFlight++
  engine.device.queue.onSubmittedWorkDone().then(() => {
    inFlight--
    const ms = performance.now() - sent
    effort = limit(effort * (ms > spare * 1.15 ? .7 : ms < spare * .8 ? 1.12 : 1), .6, 40)
  })
}
// The way to the stop bath: an arrow from the sheet, its place in the tray, and
// what to do there.
function way() {
  const held = !!sheet.held, over = held && sheet.middle()[0] > sheet.gap * .67
  const on = stage === 'wet' && !busy && engine.idle && view.distance > 1.1 && (held ? !over : sheet.lying && !sheet.tray)
  const due = on && (held || progress >= dueAt)
  for (const id of ['way', 'here']) { $(id).classList.toggle('on', on); $(id).classList.toggle('due', due) }
  $('here').hidden = stage !== 'wet'
  if (!on) return
  const at = (x, y, z) => { const p = screen([x, y, z]); return `${p.x.toFixed(1)} ${p.y.toFixed(1)}` }, half = sheet.deep, wide = sheet.wide, gap = sheet.gap
  $('place').setAttribute('d', `M${[[-wide, -half], [wide, -half], [wide, half], [-wide, half]].map(([x, y]) => at(gap + x, y, 0)).join('L')}Z`)
  $('arrow').style.display = held ? 'none' : ''
  // It rises over the walls between the trays, as the sheet has to.
  const from = wide * .6, to = gap - wide * .6
  $('arrow').setAttribute('d', 'M' + Array.from({ length: 25 }, (_, i) => at(from + (to - from) * i / 24, -half * .62, .03 + .3 * Math.sin(Math.PI * i / 24))).join('L'))
  const p = screen([gap, half * .12, 0]), across = screen([gap + wide * .84, half * .12, 0]).x - screen([gap - wide * .84, half * .12, 0]).x
  $('here').style.width = across + 'px'
  $('here').style.transform = `translate(${p.x}px,${p.y}px) translate(-50%,-50%)`
  const [head, more] = held ? ['Lower it in here', 'Let go, or turn the wheel for a slow dip'] : ['Drag the print here', progress < 1 ? 'when the shadows look right, to hold them there' : 'Fully developed. The stop bath ends it']
  if ($('here').firstChild.textContent !== head) $('here').firstChild.textContent = head
  if ($('here').lastChild.textContent !== more) $('here').lastChild.textContent = more
}
function overlay() {
  for (const [id, x] of [['tagA', 0], ['tagB', sheet.gap]]) {
    const on = room.tray && view.distance > 1.1, el = $(id)
    el.hidden = !on
    if (on) { const p = screen([x, sheet.deep + trays.margin + .1, 0]); el.style.transform = `translate(${p.x}px,${p.y}px) translate(-50%,0)` }
  }
  $('tagA').classList.toggle('now', stage === 'wet' && !sheet.tray); $('tagB').classList.toggle('now', stage === 'fixed' || !!sheet.tray)
  way()
  scaleBar($('scale'), view.distance < .5 ? view.distance * .597 / size.height * 250000 : 0)
  const t = selected !== null && stage === 'bench' ? motion.tools[selected] : null
  const show = !!t && t.z > .004
  if (drag?.kind === 'paper') {
    const p = motion.paper, far = v => (v >= 0 ? '+' : '−') + Math.abs(v * 250).toFixed(1)
    $('info').textContent = `Paper ${far(p.x)}, ${far(p.y)} mm  ${(p.angle * 180 / Math.PI).toFixed(1)}°`
  }
  $('guides').style.display = show ? '' : 'none'
  chip.hidden = $('more').hidden = !t
  if (!$('menu').hidden && !handling()) closeMenu()
  if (t) {
    const a = screen([t.x, t.y, t.z]), b = screen([t.x, t.y, 0])
    for (const [k, v] of [['x1', a.x], ['y1', a.y], ['x2', b.x], ['y2', b.y]]) $('drop').setAttribute(k, v)
    $('foot').setAttribute('cx', b.x); $('foot').setAttribute('cy', b.y)
    chip.textContent = Math.round(t.z * 250) + ' mm'
    const cx = limit(a.x + 10, 4, size.width - 100), cy = limit(a.y - 24, 4, size.height - 24)
    chip.style.transform = `translate(${cx}px,${cy}px)`; $('more').style.transform = `translate(${cx + chip.offsetWidth + 4}px,${cy}px)`
  }
}
// Four steps of the hand pass for one straight movement of the sheet.
function join(list) {
  const out = []
  for (const d of list) {
    const p = out.at(-1)
    if (p && p[4] < 4 && p[0] !== p[1] && d[0] !== d[1]) { p[1] = d[1]; p[2] += d[2]; p[3] += d[3]; p[4]++ } else out.push([...d, 1])
  }
  return out
}
let begun = false, hueAt = 0, slow = 9, drawing = 0, drawn = 0, settled = 0, ticks = 0, before = motion.pose()
function frame(now) {
  requestAnimationFrame(frame)
  if (!scene) return
  const gap = now - last, dt = Math.min(1.2, Math.max(0, gap / 1000)); last = now
  let animate = lightRoom(dt)
  if (engine.negative.glow) motion.setCeiling(lensHeight(state()) - .11)
  for (const key of keys) {
    [view[key], viewSpeed[key]] = settle(view[key], viewSpeed[key], viewGoal[key], viewRate, dt)
    if (Math.abs(view[key] - viewGoal[key]) > 1e-4 * Math.min(1, view.distance)) animate = true
  }
  if (hung.angle !== hung.goal || hung.speed) {
    [hung.angle, hung.speed] = settle(hung.angle, hung.speed, hung.goal, 7, dt); animate = true
    if (Math.abs(hung.angle - hung.goal) < 1e-5 && Math.abs(hung.speed) < 1e-4) { hung.angle = hung.goal; hung.speed = 0 }
  }
  // The timer runs in real time, also through a slow frame or while the page
  // is hidden. Once the lamp is off, a long pause needs no catching up.
  for (let i = 0; clock + stepMS <= now; i++) {
    if (!run && !waiting && now - clock > 2500) clock = now - 100
    clock += stepMS
    if (waiting && clock >= waiting.until) light(waiting.seconds)
    before = motion.pose()
    if (motion.step()) animate = true
    if (run && (++ticks % 4 === 0 || clock >= run.end)) {
      run.sample(clock, state())
      if (clock >= run.end) stop()
    }
    if (carrying()) {
      if (drag?.kind === 'sheet') aimSheet()
      const from = sheet.shape()
      if (sheet.step()) animate = true
      const rate = Number($('speed').value) * stepMS / 1000
      // Equal shapes join into one longer step.
      const last = dips.at(-1)
      if (last && last[0] === last[1] && last[1] === from && sheet.shape() === from) { last[2] += rate / developSeconds; last[3] += rate }
      else dips.push([from, sheet.shape(), rate / developSeconds, rate])
      if (sheet.drowned) soaked += rate
      else { soaked = 0; progress = Math.min(1, progress + rate / developSeconds) }
    }
  }
  if (waiting) $('time').value = '−' + (Math.max(0, waiting.until - clock) / 1000).toFixed(1)
  if (run) { keep(); $('time').value = Math.max(0, (run.end - clock) / 1000).toFixed(2); $('info').textContent = `Exposed ${(total + run.seconds).toFixed(2)} s` }
  const sent = performance.now(), backlog = !busy && (pending.length > 0 || !engine.idle)
  if (!busy) integrate(!drag && !run && (!animate || stage !== 'bench'))
  // The filters are seen turning at half the resolution, then in full.
  if (!busy && engine.negative.glow && inFlight < 2) {
    const p = motion.pose(), turned = Math.max(Math.abs(p.warm - hue.warm), Math.abs(p.tint - hue.tint))
    if (turned > 5e-4) { filter(true); hueAt = now }
    else if (engine.negative.draft && now - hueAt > 150) filter()
  }
  if (stage === 'wet' && !busy) {
    if (engine.idle && dips.length) engine.soak(join(dips.splice(0)))
    const stopping = sheet.drowned || sheet.lying && sheet.tray === 1
    $('fill').value = stopping ? soaked / stopSeconds : progress
    const phase = stopping ? 'Stop bath' : sheet.held || !sheet.lying ? 'Draining' : 'Developer'
    if ($('phase').textContent !== phase) { $('phase').textContent = phase; refresh() }
    if (engine.idle || !blank) {
      const part = closeBy()
      engine.develop(state(), false, part); sharp = !!part; blank = true
    }
    // A long exposure with much movement takes a while to add up. Nothing can
    // appear before that, so do not let the sheet be fixed blank.
    const left = engine.left
    most = engine.idle ? 0 : Math.max(most, left)
    const locked = !engine.idle || sheet.tray === 1 && !sheet.held
    if ($('primary').disabled !== locked) $('primary').disabled = locked
    const text = !engine.idle ? `Adding up the exposure, ${Math.floor(100 * (1 - left / most))}%`
      : sheet.held ? 'Lower it into the stop bath with the wheel, or let go. Whatever goes under first stops first'
      : stopping ? 'The acid stops the developer' : progress < 1 ? 'Drag the sheet into the stop bath when the shadows look right, or press Move to stop bath' : 'Fully developed. Drag the sheet into the stop bath, or press Move to stop bath'
    if ($('hint').textContent !== text) $('hint').textContent = text
    animate = true
    if (soaked >= stopSeconds) finish()
  } else if (stage === 'fixed' && fixing < 1) {
    fixing = Math.min(1, fixing + dt / fixSeconds); $('fill').value = fixing; animate = true
    if (fixing === 1) refresh()
  }
  dirty ||= animate
  if (backlog && !dirty) watch(sent)
  // An even 60 or 72 pictures a second look smoother than an uneven 120, and
  // leave time for the exposure.
  // Once nothing moves there is time to draw it in full.
  if (!dirty && quality < 1 && !drawing && !run && now - drawn > 350 && engine.idle) { quality = 1; settled = now; slow = 10; dirty = true }
  if (!dirty || drawing > 1 || !engine.negative.glow || now - drawn < 12.5) return
  dirty = false; drawn = now
  // Show the moment of this frame, not the last whole step before it.
  const pose = between(before, motion.pose(), limit((now - clock) / stepMS, 0, 1))
  const s = stage === 'bench' || stage === 'load' ? { ...settings, ...pose } : { ...state(), ...flat, angle: hung.angle, tools: [] }
  if (scene.draw(view, pack(), s, room) && !begun) { begun = true; performance.mark('First picture') }
  overlay()
  drawing++; watch(sent)
  engine.device.queue.onSubmittedWorkDone().then(() => {
    drawing--
    if (gap > 90 || drawing) return // a throttled page or a queue says nothing about the GPU
    slow = slow * .94 + (performance.now() - sent) * .06
    // Trade sharpness for smooth hands when the GPU cannot keep up. Changing
    // the resolution costs a moment itself, so do it rarely.
    if (now - settled < 1500) return
    const next = slow > 15 ? Math.max(.5, quality - .15) : slow < 7 && !run && !drag ? Math.min(1, quality + .1) : quality
    if (next !== quality) { quality = next; settled = now; slow = 10 }
  })
}

// Put back the film of the last visit, and the materials.
const former = recall().catch(error => { console.warn(error); return {} })
async function resume({ setup, film }) {
  for (const id of choices) if ([...$(id).options].some(o => o.value === setup?.[id])) $(id).value = setup[id]
  settings = { ...settings, format: $('format').value, color: $('stock').value === 'color', grade: Number($('grade').value) }
  for (const s of ['film', 'paper']) chosen[s][isSlide(s)] = $(s).value
  if (!film?.photo) return false
  try { await engine.load({ film }, null, options()) } catch (error) { console.error(error); return false }
  await prepare('Preparing the negative', () => {})
  changed({ ...film.photo, ...fileSource(film.photo.file) }, false)
  return true
}

async function main() {
  engine = await createEngine()
  engine.device.lost.then(info => { if (info.reason !== 'destroyed') notice('The graphics device was lost', 'Reload the page to continue. Saved prints are safe.') })
  engine.device.addEventListener('uncapturederror', e => console.error(e.error.message))
  settings.aspect = engine.aspect; motion.reset(engine.aspect); sheet.lay(engine.aspect)
  new ResizeObserver(resize).observe(bench); resize()
  const s = createScene(engine, canvas)
  connect(engine.device)
  s.ready.then(() => { scene = s; dirty = true })
  s.whole.then(() => { dirty = true })
  await engine.ready
  const kept = await former
  if (!await resume(kept)) await load(lake)
  for (const i of celSlots) {
    const was = kept.cels[shapes[i].cel]
    if (i !== celAt && !was) continue
    try {
      if (motion.tools[i].away) motion.bring(i)
      if (was?.clear) continue
      const own = was?.file, image = own ? await celPicture(own) : await logo()
      await engine.setCel(i, image); image.close(); cels[shapes[i].cel] = own ? { name: was.name, file: own } : { name: logoName, file: null }
      if (was?.negative) { engine.turnCel(i); motion.tools[i].neg = 1; motion.invert(i, true) }
      refresh(); touched()
    } catch (error) { console.warn('The picture on the cel could not be put back.', error) }
  }
  await s.ready
}
requestAnimationFrame(frame)
refresh()
main().catch(error => { console.error(error); busy = false; $('wait').hidden = true; notice('The darkroom could not open', error.message || String(error)) })
