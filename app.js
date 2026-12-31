import { anchors, deform, flatSheet } from './geometry.js'
import { ask, colorPad, dial } from './controls.js'
import { createEngine, lensHeight } from './engine.js'
import { createScene } from './scene.js'
import { Motion, settle, stepMS } from './motion.js'
import { outline, shapes } from './optics.js'
import { archive, download } from './prints.js'
import { decodeHDR } from './radiance.js'
import { sample } from './sample.js'
import { readStrength } from './tone.js'
import { Exposure, between } from './timeline.js'

const $ = id => document.getElementById(id)
const limit = (v, a, b) => Math.max(a, Math.min(b, v))
const canvas = $('scene'), bench = $('bench')
const motion = new Motion(shapes)
const developSeconds = 60, fixSeconds = 2.4
const flat = { x: 0, y: 0, angle: 0, bend: flatSheet }

let engine, scene, name = ''
let settings = { aperture: 8, color: true, grade: 2, format: '120', aspect: 1.5 }
let balance = [0, 0]
let stage = 'load'          // load, bench, wet, fixed, print
let busy = true, timer = 6, remaining = 0, total = 0
let photo = null, layers = [] // the negative in the carrier, and all which reached this sheet
let run = null, waiting = null, pending = [], selected = null, focusLight = true
let progress = 0, fixing = 0, png = null, refilter = false
let dirty = true, clock = performance.now(), last = clock

const state = () => ({ ...settings, ...motion.pose() })
const options = () => ({ film: $('film').value, paper: $('paper').value, format: settings.format })

function notice(title, message) {
  $('notice').querySelector('h2').textContent = title
  $('notice').querySelector('p').textContent = message
  if (!$('notice').open) $('notice').showModal()
}
document.querySelectorAll('.close').forEach(b => b.onclick = () => b.parentNode.close())
$('help').onclick = () => $('manual').showModal()

// ---- Camera -----------------------------------------------------------------
const keys = ['x', 'y', 'z', 'yaw', 'pitch', 'distance', 'shift']
const view = { x: 0, y: .02, z: .7, yaw: .5, pitch: .36, distance: 6.4, shift: 0 }
const viewSpeed = Object.fromEntries(keys.map(k => [k, 0]))
let viewGoal = { ...view }, viewName = 'work', viewRate = 7
const size = { width: 1, height: 1, ratio: 1 }
let quality = 1
const side = () => stage === 'bench' && innerWidth >= 760 ? 240 : 0 // room taken by the panel
function fitDistance(margin) {
  const usable = (size.width - side()) / size.height
  return Math.max(1 / settings.aspect / margin, 1 / (usable * margin)) / .597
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
  const distance = Math.max(base.distance, (up * Math.cos(p) + .12 + .36 * k) / .298 + up * Math.sin(p))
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
    tray: { x: 0, y: .03, z: 0, yaw: .08, pitch: 1.12, distance: fitDistance(.66) },
    print: { x: 0, y: .02, z: 0, yaw: 0, pitch: 1.553, distance: fitDistance(.8) },
  }[next]
  viewGoal.shift = shift
  viewRate = rate; dirty = true
  frameHeight()
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === next))
}
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => look(b.dataset.view))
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
  const lit = !!run || (stage === 'bench' && focusLight)
  const goal = {
    lamp: lit ? (run ? 1 : .8) : 0,
    safe: stage === 'print' ? 0 : lit ? .25 : .9,
    white: stage === 'print' ? 1 : 0,
    // From above, the enlarger would stand between the eye and the paper.
    head: (stage === 'bench' || stage === 'load') && !(view.pitch > 1.1 && eyeHeight() > motion.ceiling) ? 1 : 0,
    ripple: stage === 'wet' ? .13 : stage === 'fixed' ? .06 : 0,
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
  room.paper = stage === 'print' ? 'print' : room.tray ? 'wet' : 'project'
  room.selected = motion.held?.tool ?? selected ?? -1
  if (room.ripple > .003) { room.time += dt; moving = true }
  return moving
}

// ---- Handling ---------------------------------------------------------------
let drag = null, pointer = null
function toolAt(x, y) {
  const order = motion.tools.map((t, i) => i).sort((a, b) => motion.tools[b].z - motion.tools[a].z)
  for (const i of order) {
    const t = motion.tools[i]
    if (t.z > eyeHeight() - .1) continue
    const [px, py] = ground(x, y, t.z)
    const c = Math.cos(t.angle), s = Math.sin(t.angle), qx = px - t.x, qy = py - t.y
    const reach = view.distance / size.height * 6
    if (outline(shapes[i].kind, (c * qx + s * qy) / t.scale, (c * qy - s * qx) / t.scale, t.scale) * t.scale < reach) return i
  }
  return null
}
const paperPoint = (u, v) => {
  const p = motion.paper, [a, b, z] = deform(u, v, settings.aspect, p.bend)
  const x = a - .5, y = (b - .5) / settings.aspect, c = Math.cos(p.angle), s = Math.sin(p.angle)
  return [p.x + c * x - s * y, p.y + s * x + c * y, z]
}
function paperAt(x, y) {
  const p = motion.paper
  // Corners and edges already in the air are caught where they are seen.
  let caught = null, best = 30
  anchors.forEach((a, i) => {
    if (p.bend[i] < .001 && (p.bend[8] < .001 || a[0] !== p.bend[9] || a[1] !== p.bend[10])) return
    const q = screen(paperPoint(...a)), d = Math.hypot(q.x - x, q.y - y)
    if (d < best) { best = d; caught = a }
  })
  if (caught) return { anchor: caught }
  const [gx, gy] = ground(x, y), c = Math.cos(p.angle), s = Math.sin(p.angle)
  const u = c * (gx - p.x) + s * (gy - p.y) + .5, v = (c * (gy - p.y) - s * (gx - p.x)) * settings.aspect + .5
  const px = view.distance * .597 / size.height, near = limit(px * 13, .008, .05)
  const du = Math.min(u, 1 - u), dv = Math.min(v, 1 - v) / settings.aspect
  if (du < -px * 6 || dv < -px * 6) return null
  if (du > near && dv > near) return { sheet: true }
  const corner = du < near * 2.6 && dv < near * 2.6
  return { anchor: corner ? [Math.round(u), Math.round(v)] : du < dv ? [Math.round(u), .5] : [.5, Math.round(v)] }
}
const handling = () => stage === 'bench' && !busy
function touched() { dirty = true }

canvas.onpointerdown = e => {
  if (drag || !scene) return
  const [x, y] = local(e)
  e.preventDefault(); document.activeElement?.blur()
  canvas.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, x, y, kind: 'orbit' }
  if (e.button === 1) drag.kind = 'pan'
  else if (handling()) {
    if (e.button === 2) {
      // Your own hand is never above your eyes.
      motion.tools[6].hover = Math.min(motion.tools[6].hover, Math.max(.05, eyeHeight() - .5))
      motion.reach(...ground(x, y, motion.tools[6].z)); hold(x, y)
    } else {
      const i = toolAt(x, y), paper = i === null && paperAt(x, y)
      if (i !== null) {
        const t = motion.tools[i]
        selected = i; motion.grabTool(i, ...ground(x, y, t.z)); hold(x, y)
      } else if (paper?.sheet) { selected = null; drag.at = ground(x, y); motion.grabPaper(...drag.at); drag.kind = 'paper' }
      else if (paper) {
        selected = null
        motion.grabEdge(paper.anchor, e.shiftKey); drag.kind = 'edge'; drag.anchor = paper.anchor; drag.sum = 0
      } else selected = null
    }
  }
  canvas.style.cursor = drag.kind === 'tool' || drag.kind === 'paper' || drag.kind === 'edge' ? 'grabbing' : 'move'
  touched()
}
canvas.onpointermove = e => {
  const [x, y] = local(e)
  pointer = [x, y]
  if (!drag) {
    if (scene && handling()) {
      const p = toolAt(x, y) !== null ? 'grab' : paperAt(x, y)
      canvas.style.cursor = !p ? '' : p === 'grab' || p.sheet ? 'grab' : 'pointer'
    } else canvas.style.cursor = ''
    return
  }
  if (e.pointerId !== drag.id) return
  const dx = x - drag.x, dy = y - drag.y
  if (drag.kind === 'orbit') {
    viewGoal.yaw = limit(viewGoal.yaw - dx * .006, -2.4, 2.4); viewGoal.pitch = limit(viewGoal.pitch + dy * .005, .1, 1.553); viewRate = 18
  } else if (drag.kind === 'pan') {
    const a = ground(drag.x, drag.y), b = ground(x, y)
    viewGoal.x = limit(viewGoal.x + a[0] - b[0], -1.2, 1.2); viewGoal.y = limit(viewGoal.y + a[1] - b[1], -1.2, 1.2); viewRate = 18
  } else if (drag.kind === 'edge') {
    const a = ground(drag.x, drag.y), b = ground(x, y), p = motion.paper
    const ax = 2 * drag.anchor[0] - 1, ay = 2 * drag.anchor[1] - 1, n = Math.hypot(ax, ay)
    const c = Math.cos(p.angle), s = Math.sin(p.angle), ix = (c * ax - s * ay) / n, iy = (s * ax + c * ay) / n
    const span = Math.abs(ax / n) + Math.abs(ay / n) / settings.aspect
    drag.sum -= ((b[0] - a[0]) * ix + (b[1] - a[1]) * iy) / span * (e.altKey ? .1 : 1) * 1.9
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
  const paper = drag.kind === 'paper'
  if (motion.held) motion.release(drag.kind === 'tool' && !drag.free ? ground(drag.px, drag.py) : undefined)
  drag = null; canvas.style.cursor = ''
  if (paper) refresh()
  frameHeight(); touched()
}
canvas.onpointerup = canvas.onlostpointercapture = drop
canvas.oncontextmenu = e => e.preventDefault()
canvas.ondblclick = e => {
  if (!handling() || toolAt(...local(e)) !== null) return
  if (paperAt(...local(e))) { motion.flatten(); touched() }
}
canvas.addEventListener('wheel', e => {
  e.preventDefault()
  if (!scene) return
  const n = -limit(e.deltaMode ? e.deltaY / 3 : e.deltaY / 100 || e.deltaX / 100, -3, 3), [x, y] = local(e)
  const i = handling() ? motion.held?.tool ?? (drag ? null : toolAt(x, y)) : null
  if (i !== null) {
    selected = i
    const t = motion.tools[i]
    if (e.altKey) motion.rotate(i, n * .07)
    else if (e.shiftKey || drag) { if (drag?.kind === 'tool') { drag.free = true; track(0, 0) } motion.setHeight(i, Math.min(t.height, motion.ceiling) + n * (.02 + t.height * .05)); frameHeight() }
    else { motion.resize(i, Math.exp(n * .09)); frameHeight() }
  } else if (!drag) {
    // Move toward the point under the cursor.
    const d = limit(viewGoal.distance * Math.exp(-n * .13), .045, 9), k = 1 - d / viewGoal.distance, [gx, gy] = ground(x, y)
    viewGoal.x += (limit(gx, -1.4, 1.4) - viewGoal.x) * k; viewGoal.y += (limit(gy, -1.2, 1.4) - viewGoal.y) * k
    viewGoal.z *= Math.min(1, 1 - k * .8); viewGoal.distance = d; near = null; viewRate = 13
  }
  touched()
}, { passive: false })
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
const focusDial = dial($('focus'), { label: 'Focus', min: -1, max: 1, value: 0, format: v => mm(v * 60), change: v => { motion.setOptics({ focus: v }); touched() } })
dial($('zoom'), { label: 'Enlarge', min: .5, max: 2.5, value: .93, format: v => v.toFixed(2) + '×', change: v => { motion.setOptics({ zoom: v }); touched() } })
const fstops = [4, 5.6, 8, 11, 16, 22]
dial($('aperture'), { label: 'Lens', min: 0, max: 5, value: 2, stops: [0, 1, 2, 3, 4, 5], format: v => 'f/' + fstops[v], change: v => { settings = { ...settings, aperture: fstops[v] }; change() } })
const pad = colorPad($('pad'), (x, y) => { balance = [x, y]; refilter = true; touched() })
$('controls').onclick = () => { const on = $('panel').classList.toggle('open'); $('controls').setAttribute('aria-pressed', on) }
$('neutral').onclick = () => pad.set(0, 0)
// Settings that jump split the exposure at this instant.
function change() { run?.sample(clock, state()); touched() }
function filter() {
  // Moving toward warm removes yellow light filtration, as at a color head.
  const cc = engine.filter([0, -40 * balance[1], -40 * balance[0]], $('carrier').value === 'filed')
  $('pack').innerHTML = ['C', 'M', 'Y'].map((c, i) => `<span>${c} ${cc[i].toFixed(1)}</span>`).join('')
  refilter = false; dirty = true
}

// ---- Sheet, timer and baths -------------------------------------------------
function refresh() {
  document.body.dataset.stage = stage
  const onBench = stage === 'bench'
  $('wait').hidden = !busy
  $('panel').inert = busy || !!run || !!waiting
  // An exposed sheet stays what it is. Another negative may follow on it.
  for (const id of ['stock', 'paper']) { $(id).disabled = total > 0; $(id).title = total ? 'Start a new sheet to change this' : '' }
  $('tones').disabled = !photo?.encoded
  document.querySelectorAll('.color').forEach(l => l.hidden = !settings.color)
  $('head').hidden = !settings.color; $('gradeRow').hidden = settings.color
  $('timer').hidden = $('delayRow').hidden = !onBench; $('bath').hidden = stage !== 'wet' && stage !== 'fixed'
  $('next').hidden = !onBench || !total; $('next').disabled = !!run || !!waiting
  $('discard').hidden = !(onBench && total > 0) && stage !== 'print'
  $('discard').disabled = !!run || !!waiting
  const p = $('primary')
  p.disabled = busy || (stage === 'fixed' && fixing < 1)
  const [icon, label] = onBench ? waiting ? ['stop', 'Cancel'] : run ? ['pause', 'Pause'] : ['expose', remaining ? 'Resume' : total ? 'Expose again' : 'Expose']
    : stage === 'wet' ? ['stop', 'Stop'] : stage === 'fixed' ? ['light', 'Lights on'] : ['save', 'Save PNG']
  p.querySelector('use').setAttribute('href', '#i-' + icon); p.querySelector('span').textContent = label
  $('phase').textContent = stage === 'wet' ? 'Developer' : fixing < 1 ? 'Stop and fix' : 'Fixed'
  $('speed').hidden = stage !== 'wet'
  $('time').disabled = $('delay').disabled = !!run || !!waiting
  if (!run) $('time').value = (remaining || timer).toFixed(2)
  $('focusLight').setAttribute('aria-pressed', focusLight)
  document.body.classList.toggle('lit', !!run)
  $('hint').textContent = busy ? '' : onBench ? waiting ? 'The lamp comes on in a moment. Take hold of a tool or the paper' : run ? 'Exposing. Shade with a tool or hold the right button for your hand'
    : total ? 'The image is latent. Expose again, open another photo to add it, or develop' : focusLight ? 'Focus light. The paper is safe until you expose' : 'Safelight'
    : stage === 'wet' ? 'Stop when the shadows look right' : stage === 'fixed' ? 'Red light hides the colors. Turn on the lights' : 'Kept in Prints'
  $('info').textContent = total ? `Exposed ${total.toFixed(2)} s` : engine ? `${engine.width} × ${engine.height}` : ''
  dirty = true
}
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
  if (engine.negative.fit.some(v => v < 1)) { reload(false); return } // give the photo a sheet of its own shape
  engine.clear(); pending = []; layers = []; total = remaining = progress = fixing = 0; png = null; waiting = null
  motion.clearPaper(); stage = 'bench'; look('work', 5); refresh()
}
// The lamp waits a moment after the button, time to take hold of a tool.
function start(seconds) {
  if (refilter) filter()
  const delay = Number($('delay').value)
  if (delay) waiting = { until: clock + delay * 1000, seconds }
  else light(seconds)
  refresh()
}
function light(seconds) {
  waiting = null; layers.push({ name, film: $('film').selectedOptions[0].text })
  run = new Exposure(clock, seconds, state()); refresh()
}
function stop() {
  if (waiting) { waiting = null; refresh() }
  if (!run) return
  run.sample(clock, state()); pending.push(...run.take())
  total += run.seconds; remaining = Math.max(0, (run.end - run.last) / 1000)
  if (remaining < .005) remaining = 0
  run = null; refresh()
}
let most = 0
let blank = false // the tray shows this sheet, not the last one
function develop() { stage = 'wet'; progress = 0; blank = false; look('tray', 4); selected = null; refresh(); addUp() }
// Nothing else needs the GPU now, so do not wait for the next picture. This
// also goes on while the page is in the background.
async function addUp() {
  while (pending.length) engine.expose(...pending.shift())
  engine.commit()
  while (stage === 'wet' && !engine.idle) { engine.work(45); await engine.device.queue.onSubmittedWorkDone() }
}
function finish() { stage = 'fixed'; fixing = 0; engine.develop({ ...state(), progress }, true); refresh() }
function lightsOn() {
  stage = 'print'; look('print', 4); refresh()
  const each = key => [...new Set(layers.map(l => l[key]))].join(' + ')
  const meta = { name: each('name'), seconds: total, color: settings.color, aperture: settings.aperture, grade: settings.grade,
    film: each('film'), paper: $('paper').selectedOptions[0].text, width: engine.width, height: engine.height, pack: engine.pack }
  $('saved').textContent = 'Saving'
  png = engine.exportPNG()
  png.then(async blob => { await archive(blob, meta); $('saved').textContent = '' })
    .catch(error => { console.error(error); $('saved').textContent = ''; notice('This print was not stored', 'Use Save PNG to keep it. Browser storage may be full or unavailable.') })
}
$('primary').onclick = async () => {
  if (busy) return
  if (stage === 'bench') run || waiting ? stop() : start(remaining || timer)
  else if (stage === 'wet') finish()
  else if (stage === 'fixed') lightsOn()
  else if (stage === 'print') download(await png, 'Hikinobashi-print')
}
$('next').onclick = develop
$('discard').onclick = () => { if (stage === 'print' || confirm('Discard this exposed sheet?')) newSheet() }
$('delay').value = localStorage.getItem('delay') ?? '2'
$('delay').onchange = e => localStorage.setItem('delay', e.target.value)
$('focusLight').onclick = () => { focusLight = !focusLight; refresh() }

window.addEventListener('keydown', e => {
  if (busy || e.target.closest('input,select,dialog') || document.querySelector('dialog[open]')) return
  const digit = { Digit1: 'bench', Digit2: 'work', Digit3: 'top' }[e.code]
  if (digit) look(digit)
  else if (e.code === 'KeyF') look(stage === 'bench' ? viewName : stage === 'print' ? 'print' : 'tray')
  else if (e.code === 'KeyL' && stage === 'bench') $('focusLight').click()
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
    await job(); filter(); return true } catch (error) { console.error(error); notice('That did not work', error.message || String(error)); return false } finally { busy = false; refresh() }
}
// keep: put the photo in the carrier and leave sheet and tools as they are.
async function load(source, keep = false) {
  const input = await source.read()
  const long = Math.max(input.width, input.height), ratio = 4096 / long
  const dims = { width: Math.max(8, Math.round(input.width * ratio)), height: Math.max(8, Math.round(input.height * ratio)) }
  let next = input
  if (!input.linear) {
    // Keep native pixels; only sources beyond 8192 px are reduced here.
    const k = Math.min(1, 8192 / long)
    next = new OffscreenCanvas(Math.max(1, Math.round(input.width * k)), Math.max(1, Math.round(input.height * k)))
    const c = next.getContext('2d')
    c.fillStyle = '#fff'; c.fillRect(0, 0, next.width, next.height); c.imageSmoothingQuality = 'high'
    c.drawImage(input, 0, 0, next.width, next.height)
  }
  const encoded = !input.linear && !input.texture
  const ok = await prepare('Preparing the negative', () => {
    const tone = $('tones').value === 'auto' && encoded ? readStrength(next) : Number($('tones').value) || 0
    return engine.load(next, dims, { ...options(), tone }, keep)
  })
  if (!ok) return
  if (source !== photo) misfocus()
  photo = { ...source, encoded }; name = source.name; $('filename').textContent = name
  if (keep) { remaining = 0; refresh(); return }
  settings = { ...settings, aspect: engine.aspect }
  motion.reset(engine.aspect)
  newSheet()
}
const reload = keep => load(photo, keep).catch(error => notice('Could not read the photo again', error.message))
// A fresh negative never sits exactly in focus.
function misfocus() {
  const f = (Math.random() < .5 ? -1 : 1) * (.24 + Math.random() * .16)
  focusDial.set(f); motion.setOptics({ focus: f })
}
async function open(file) {
  if (!file || busy || run || waiting) return
  let keep = false
  if (total && stage === 'bench') {
    const answer = await ask($('again'))
    if (answer === 'cancel') return
    keep = answer === 'keep'
  } else if (total && stage !== 'print' && !confirm('Discard this sheet and load a new negative?')) return
  const source = { name: file.name, read: async () => /\.hdr$/i.test(file.name) ? decodeHDR(await file.arrayBuffer()) : createImageBitmap(file) }
  try { await load(source, keep) }
  catch (error) { console.error(error); notice('Could not open that file', 'Choose a JPEG, PNG, WebP, AVIF or Radiance HDR image.') }
}
$('open').onclick = () => $('file').click()
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; open(f) }
bench.ondragover = e => e.preventDefault()
bench.ondrop = e => { e.preventDefault(); open(e.dataTransfer.files[0]) }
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
  if (await prepare('Developing the film', () => engine.restock(options()))) { if (id !== 'paper') misfocus() }
  else settings = { ...settings, format: old }
}
$('tones').onchange = () => reload(true)
$('carrier').onchange = () => filter()
$('stock').onchange = () => {
  settings = { ...settings, color: $('stock').value === 'color' }
  // Black and white paper is for negatives.
  if (!settings.color && isSlide('film')) { $('film').value = chosen.film[0]; $('film').onchange() }
  refresh()
}
$('grade').onchange = () => { settings = { ...settings, grade: Number($('grade').value) }; touched() }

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
function overlay() {
  const t = selected !== null && stage === 'bench' ? motion.tools[selected] : null
  const show = !!t && t.z > .004
  if (drag?.kind === 'paper') {
    const p = motion.paper, far = v => (v >= 0 ? '+' : '−') + Math.abs(v * 250).toFixed(1)
    $('info').textContent = `Paper ${far(p.x)}, ${far(p.y)} mm  ${(p.angle * 180 / Math.PI).toFixed(1)}°`
  }
  $('guides').style.display = show ? '' : 'none'
  chip.hidden = !t
  if (t) {
    const a = screen([t.x, t.y, t.z]), b = screen([t.x, t.y, 0])
    for (const [k, v] of [['x1', a.x], ['y1', a.y], ['x2', b.x], ['y2', b.y]]) $('drop').setAttribute(k, v)
    $('foot').setAttribute('cx', b.x); $('foot').setAttribute('cy', b.y)
    chip.textContent = Math.round(t.z * 250) + ' mm'
    chip.style.transform = `translate(${limit(a.x + 10, 4, size.width - 70)}px,${limit(a.y - 24, 4, size.height - 24)}px)`
  }
}
let slow = 9, drawing = 0, drawn = 0, settled = 0, ticks = 0, before = motion.pose()
function frame(now) {
  requestAnimationFrame(frame)
  if (!scene) return
  const gap = now - last, dt = Math.min(1.2, Math.max(0, gap / 1000)); last = now
  let animate = lightRoom(dt)
  if (engine.negative.glow) motion.setCeiling(lensHeight(state()) - .11)
  for (const key of keys) {
    [view[key], viewSpeed[key]] = settle(view[key], viewSpeed[key], viewGoal[key], viewRate, dt)
    if (Math.abs(view[key] - viewGoal[key]) > 1e-4) animate = true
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
  }
  if (waiting) $('time').value = '−' + (Math.max(0, waiting.until - clock) / 1000).toFixed(1)
  if (run) { pending.push(...run.take()); $('time').value = Math.max(0, (run.end - clock) / 1000).toFixed(2); $('info').textContent = `Exposed ${(total + run.seconds).toFixed(2)} s` }
  const sent = performance.now(), backlog = !busy && (pending.length > 0 || !engine.idle)
  if (!busy) integrate(!drag && !run && (!animate || stage !== 'bench'))
  if (refilter && !run && !pending.length && !busy && engine.idle && inFlight < 2) filter()
  if (stage === 'wet' && !busy) {
    if (engine.idle) progress = Math.min(1, progress + dt * Number($('speed').value) / developSeconds)
    $('fill').value = progress
    if (engine.idle || !blank) { engine.develop({ ...state(), progress }, false); blank = true }
    // A long exposure with much movement takes a while to add up. Nothing can
    // appear before that, so do not let the sheet be fixed blank.
    const left = engine.left
    most = engine.idle ? 0 : Math.max(most, left)
    if ($('primary').disabled !== !engine.idle) $('primary').disabled = !engine.idle
    const text = engine.idle ? 'Stop when the shadows look right' : `Adding up the exposure, ${Math.floor(100 * (1 - left / most))}%`
    if ($('hint').textContent !== text) $('hint').textContent = text
    animate = true
    if (progress >= 1) finish()
  } else if (stage === 'fixed' && fixing < 1) {
    fixing = Math.min(1, fixing + dt / fixSeconds); $('fill').value = fixing; animate = true
    if (fixing === 1) refresh()
  }
  dirty ||= animate
  if (backlog && !dirty) watch(sent)
  // An even 60 or 72 pictures a second look smoother than an uneven 120, and
  // leave time for the exposure.
  if (!dirty || drawing > 1 || !engine.negative.glow || now - drawn < 12.5) return
  dirty = false; drawn = now
  // Show the moment of this frame, not the last whole step before it.
  const pose = between(before, motion.pose(), limit((now - clock) / stepMS, 0, 1))
  const s = stage === 'bench' || stage === 'load' ? { ...settings, ...pose } : { ...state(), ...flat, tools: [] }
  scene.draw(view, pack(), s, room)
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

async function main() {
  engine = await createEngine()
  engine.device.lost.then(info => { if (info.reason !== 'destroyed') notice('The graphics device was lost', 'Reload the page to continue. Saved prints are safe.') })
  engine.device.addEventListener('uncapturederror', e => console.error(e.error.message))
  new ResizeObserver(resize).observe(bench); resize()
  const s = createScene(engine, canvas)
  await Promise.all([s.ready, engine.ready]); scene = s
  await load({ name: 'Lake at first light', read: () => sample(engine.device) })
}
requestAnimationFrame(frame)
refresh()
main().catch(error => { console.error(error); busy = false; $('wait').hidden = true; notice('The darkroom could not open', error.message || String(error)) })
