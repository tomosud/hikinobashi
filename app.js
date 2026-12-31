import { deform } from './geometry.js'
import { colorPad, dial } from './controls.js'
import { createEngine } from './engine.js'
import { createScene } from './scene.js'
import { Motion, settle, stepMS } from './motion.js'
import { outline, shapes } from './optics.js'
import { archive, download } from './prints.js'
import { decodeHDR } from './radiance.js'
import { sample } from './sample.js'
import { Exposure, stripFactors, testStrip } from './timeline.js'

const $ = id => document.getElementById(id)
const limit = (v, a, b) => Math.max(a, Math.min(b, v))
const canvas = $('scene'), bench = $('bench')
const motion = new Motion(shapes)
const developSeconds = 60, fixSeconds = 2.4
const flat = { x: 0, y: 0, angle: 0, bend: [1, 1, 0, 0] }

let engine, scene, name = ''
let settings = { aperture: 8, color: true, grade: 2, format: '120', aspect: 1.5 }
let balance = [0, 0]
let stage = 'load'          // load, bench, wet, fixed, print
let busy = true, timer = 6, remaining = 0, total = 0
let run = null, strip = null, pending = [], selected = null, focusLight = true
let progress = 0, fixing = 0, isStrip = false, png = null, refilter = false
let dirty = true, clock = performance.now(), last = clock, gpuJobs = 0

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
function look(next = viewName, rate = 7) {
  viewName = next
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
  const lit = !!run || (stage === 'bench' && focusLight && !strip)
  const goal = {
    lamp: lit ? (run ? 1 : .8) : 0,
    safe: stage === 'print' ? 0 : lit ? .25 : .9,
    white: stage === 'print' ? 1 : 0,
    head: stage === 'bench' || stage === 'load' ? 1 : 0,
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
    const t = motion.tools[i], [px, py] = ground(x, y, t.z)
    const c = Math.cos(t.angle), s = Math.sin(t.angle), qx = px - t.x, qy = py - t.y
    const reach = view.distance / size.height * 6
    if (outline(shapes[i].kind, (c * qx + s * qy) / t.scale, (c * qy - s * qx) / t.scale) * t.scale < reach) return i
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
  const lifted = Math.max(p.bend[2], p.bend[3]) > .001
  if (lifted) {
    const q = screen(paperPoint(p.bend[0], p.bend[1]))
    if (Math.hypot(q.x - x, q.y - y) < 30) return { anchor: p.bend.slice(0, 2) }
  }
  const [gx, gy] = ground(x, y), c = Math.cos(p.angle), s = Math.sin(p.angle)
  const u = c * (gx - p.x) + s * (gy - p.y) + .5, v = (c * (gy - p.y) - s * (gx - p.x)) * settings.aspect + .5
  const px = view.distance * .597 / size.height, near = limit(px * 13, .008, .05)
  const du = Math.min(u, 1 - u), dv = Math.min(v, 1 - v) / settings.aspect
  if (du < -px * 6 || dv < -px * 6) return null
  if (du > near && dv > near) return { sheet: true }
  const corner = du < near * 2.6 && dv < near * 2.6
  return { anchor: corner ? [Math.round(u), Math.round(v)] : du < dv ? [Math.round(u), .5] : [.5, Math.round(v)] }
}
const handling = () => stage === 'bench' && !busy && !strip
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
      const z = motion.tools[6].hover, [gx, gy] = ground(x, y, z)
      motion.reach(gx, gy); drag.kind = 'tool'; drag.z = z
    } else {
      const i = toolAt(x, y), paper = i === null && paperAt(x, y)
      if (i !== null) {
        const t = motion.tools[i], [gx, gy] = ground(x, y, t.z)
        selected = i; motion.grabTool(i, gx, gy); drag.kind = 'tool'
      } else if (paper?.sheet) { selected = null; motion.grabPaper(...ground(x, y)); drag.kind = 'paper' }
      else if (paper) {
        selected = null
        motion.grabEdge(paper.anchor, e.shiftKey); drag.kind = 'edge'; drag.anchor = paper.anchor; drag.sum = 0
      } else selected = null
    }
    drag.cursor = [x, y]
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
    drag.cursor[0] += dx * k; drag.cursor[1] += dy * k
    follow()
  }
  drag.x = x; drag.y = y
  touched()
}
// Keep the grabbed point under the cursor, also while the tool rises.
function follow() {
  if (drag?.cursor && motion.held && !motion.held.edge) motion.point(...ground(...drag.cursor, drag.kind === 'tool' ? motion.tools[motion.held.tool].z : 0))
}
function drop() {
  if (!drag) return
  if (motion.held) motion.release()
  drag = null; canvas.style.cursor = ''; touched()
}
canvas.onpointerup = canvas.onlostpointercapture = drop
canvas.oncontextmenu = e => e.preventDefault()
canvas.ondblclick = e => {
  if (!handling() || toolAt(...local(e)) !== null) return
  if (paperAt(...local(e))) { motion.paper.lift = [0, 0]; motion.still = false; touched() }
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
    else if (e.shiftKey || drag) motion.setHeight(i, t.height + n * .024)
    else motion.resize(i, Math.exp(n * .07))
  } else if (!drag) {
    // Move toward the point under the cursor.
    const d = limit(viewGoal.distance * Math.exp(-n * .13), .28, 9), k = 1 - d / viewGoal.distance, [gx, gy] = ground(x, y)
    viewGoal.x += (limit(gx, -1.4, 1.4) - viewGoal.x) * k; viewGoal.y += (limit(gy, -1.2, 1.4) - viewGoal.y) * k
    viewGoal.z *= Math.min(1, 1 - k * .8); viewGoal.distance = d; viewRate = 13
  }
  touched()
}, { passive: false })
const chip = $('height')
chip.onpointerdown = e => { chip.setPointerCapture(e.pointerId); chip.held = [e.clientY, motion.tools[selected].height]; e.preventDefault() }
chip.onpointermove = e => {
  if (!chip.held || selected === null) return
  motion.setHeight(selected, chip.held[1] + (chip.held[0] - e.clientY) * view.distance * .597 / size.height / Math.max(.35, Math.cos(view.pitch)) * (e.altKey ? .1 : 1))
  touched()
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
  $('panel').inert = busy || !!run || !!strip
  $('materials').disabled = total > 0
  for (const s of $('materials').querySelectorAll('select')) s.title = total ? 'Start a new sheet to change this' : ''
  document.querySelectorAll('.color').forEach(l => l.hidden = !settings.color)
  $('head').hidden = !settings.color; $('gradeRow').hidden = settings.color
  $('timer').hidden = !onBench; $('bath').hidden = stage !== 'wet' && stage !== 'fixed'
  $('secondary').hidden = !onBench || total > 0
  $('secondary').disabled = busy || !!run
  $('next').hidden = !onBench || !total || !!strip; $('next').disabled = !!run
  $('discard').hidden = !(onBench && total > 0 && !strip) && stage !== 'print'
  $('discard').disabled = !!run
  const p = $('primary')
  p.disabled = busy || (stage === 'fixed' && fixing < 1)
  p.textContent = onBench ? strip ? 'Cancel' : run ? 'Pause' : remaining ? 'Resume' : total ? 'Expose again' : 'Expose'
    : stage === 'wet' ? 'Stop' : stage === 'fixed' ? 'Lights on' : 'Save PNG'
  $('phase').textContent = stage === 'wet' ? 'Developer' : fixing < 1 ? 'Stop and fix' : 'Fixed'
  $('speed').hidden = stage !== 'wet'
  $('time').disabled = !!run || !!strip
  if (!run) $('time').value = (remaining || timer).toFixed(1)
  $('focusLight').setAttribute('aria-pressed', focusLight)
  document.body.classList.toggle('lit', !!run)
  $('bands').hidden = !(isStrip && stage === 'print')
  $('hint').textContent = busy ? '' : onBench ? strip ? 'The card covers one more band after each pulse' : run ? 'Exposing. Shade with a tool or hold the right button for your hand'
    : total ? 'The image is latent. Expose again or develop' : focusLight ? 'Focus light. The paper is safe until you expose' : 'Safelight'
    : stage === 'wet' ? 'Stop when the shadows look right' : stage === 'fixed' ? 'Red light hides the colors. Turn on the lights' : isStrip ? 'Click a time to use it for the next sheet' : 'Kept in Prints'
  $('info').textContent = total ? `Exposed ${total.toFixed(1)} s` : engine ? `${engine.width} × ${engine.height}` : ''
  document.querySelectorAll('[data-time]').forEach(b => b.classList.toggle('on', Math.abs(b.dataset.time - timer) < .051))
  dirty = true
}
function setTime(t) { timer = limit(Math.round((Number(t) || timer) * 10) / 10, .1, 99.9); remaining = 0; refresh() }
$('time').onchange = e => setTime(e.target.value)
$('time').onfocus = e => e.target.select()
$('time').onkeydown = e => { if (e.key === 'Enter') e.target.blur() }
$('timer').addEventListener('wheel', e => { e.preventDefault(); if (!run && !strip) setTime(timer - Math.sign(e.deltaY) * (e.shiftKey ? .1 : .5)) }, { passive: false })
$('plus').onclick = () => { if (!run && !strip) setTime(timer + .5) }
$('minus').onclick = () => { if (!run && !strip) setTime(timer - .5) }

function newSheet() {
  engine.clear(); pending = []; total = remaining = progress = fixing = 0; isStrip = false; png = null; strip = null
  motion.clearPaper(); stage = 'bench'; look('work', 5); refresh()
}
function start(seconds) { if (refilter) filter(); run = new Exposure(clock, seconds, state()); refresh() }
function stop() {
  if (!run) return
  run.sample(clock, state()); pending.push(...run.take())
  total += run.seconds; remaining = Math.max(0, (run.end - run.last) / 1000)
  if (remaining < .02) remaining = 0
  run = null; refresh()
}
const cover = motion.tools.length
function startStrip() {
  isStrip = true
  strip = { path: testStrip({ ...settings, ...motion.optics, ...flat }, timer), i: 0, until: clock + 500, on: false, x: -1.6, v: 0 }
  motion.clearPaper(); selected = null; refresh()
}
function stepStrip(dt) {
  if (!strip) return
  // The opaque card, seen in the scene, slides to the edge of the next band.
  const goal = strip.i ? strip.i / 5 - .5 : -.62;
  [strip.x, strip.v] = settle(strip.x, strip.v, goal, 11, dt)
  dirty = true
  if (clock < strip.until) return
  if (strip.on) {
    pending.push(strip.path[strip.i++]); total += timer / 3; strip.on = false; run = null
    if (strip.i === 5) { strip = null; develop(); return }
    strip.until = clock + 560
  } else { strip.on = true; strip.until = clock + timer / 3 * 1000; run = { strip: true } }
  refresh()
}
function develop() { stage = 'wet'; progress = 0; look('tray', 4); selected = null; refresh() }
function finish() { stage = 'fixed'; fixing = 0; engine.develop({ ...state(), progress }, true); refresh() }
function lightsOn() {
  stage = 'print'; look('print', 4); refresh()
  if (isStrip) labelBands($('bands'))
  const meta = { name, seconds: total, test: isStrip, color: settings.color, aperture: settings.aperture, grade: settings.grade,
    film: $('film').selectedOptions[0].text, paper: $('paper').selectedOptions[0].text, width: engine.width, height: engine.height, pack: engine.pack }
  $('saved').textContent = 'Saving'
  png = engine.exportPNG()
  png.then(async blob => { if (isStrip) await showReference(blob); await archive(blob, meta); $('saved').textContent = '' })
    .catch(error => { console.error(error); $('saved').textContent = ''; notice('This print was not stored', 'Use Save PNG to keep it. Browser storage may be full or unavailable.') })
}
function labelBands(host) {
  const base = timer
  host.replaceChildren(...stripFactors.map(f => {
    const b = document.createElement('button'), t = Math.max(.1, Math.round(base * f * 10) / 10)
    b.textContent = t.toFixed(1) + ' s'; b.dataset.time = t; b.onclick = () => setTime(t)
    return b
  }))
}
async function showReference(blob) {
  const figure = $('reference'), img = figure.querySelector('img')
  if (img.src) URL.revokeObjectURL(img.src)
  img.src = URL.createObjectURL(blob)
  labelBands(figure.querySelector('div')); figure.hidden = false; refresh()
}
$('primary').onclick = async () => {
  if (busy) return
  if (strip) newSheet()
  else if (stage === 'bench') run ? stop() : start(remaining || timer)
  else if (stage === 'wet') finish()
  else if (stage === 'fixed') lightsOn()
  else if (stage === 'print') download(await png, 'Hikinobashi-' + (isStrip ? 'strip' : 'print'))
}
$('secondary').onclick = startStrip
$('next').onclick = develop
$('discard').onclick = () => { if (stage === 'print' || confirm('Discard this exposed sheet?')) newSheet() }
$('focusLight').onclick = () => { focusLight = !focusLight; refresh() }

window.addEventListener('keydown', e => {
  if (busy || e.target.closest('input,select,dialog') || document.querySelector('dialog[open]')) return
  const digit = { Digit1: 'bench', Digit2: 'work', Digit3: 'top' }[e.code]
  if (digit) look(digit)
  else if (e.code === 'KeyF') look(stage === 'bench' ? viewName : stage === 'print' ? 'print' : 'tray')
  else if (e.code === 'KeyL' && stage === 'bench') $('focusLight').click()
  else if (e.code === 'Space' && !e.repeat && stage === 'bench' && !strip) $('primary').click()
  else if (e.key.startsWith('Arrow') && handling()) {
    const k = (e.shiftKey ? 2 : .25) / 250, dx = k * ((e.key === 'ArrowRight') - (e.key === 'ArrowLeft')), dy = k * ((e.key === 'ArrowDown') - (e.key === 'ArrowUp'))
    if (selected !== null) motion.nudgeTool(selected, dx, dy); else motion.nudgePaper(dx, dy)
    touched()
  } else return
  e.preventDefault()
})
const suspend = () => { drop(); if (run && !strip) stop() }
window.addEventListener('blur', suspend)
document.addEventListener('visibilitychange', () => { if (document.hidden) suspend() })

// ---- Negative and materials ---------------------------------------------------
async function prepare(message, job) {
  busy = true; $('wait').textContent = message; refresh()
  // Let the message paint before the GPU gets busy.
  await new Promise(r => setTimeout(r, 40))
  try { await job(); filter(); return true } catch (error) { console.error(error); notice('That did not work', error.message || String(error)); return false } finally { busy = false; refresh() }
}
async function load(input, label) {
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
  const ok = await prepare('Preparing the negative', () => engine.load(next, dims, options()))
  if (!ok) return
  name = label; $('filename').textContent = label
  settings = { ...settings, aspect: engine.aspect }
  motion.reset(engine.aspect); $('reference').hidden = true
  misfocus(); newSheet()
}
// A fresh negative never sits exactly in focus.
function misfocus() {
  const f = (Math.random() < .5 ? -1 : 1) * (.24 + Math.random() * .16)
  focusDial.set(f); motion.setOptics({ focus: f })
}
async function open(file) {
  if (!file || busy || run || strip) return
  if (total && stage !== 'print' && !confirm('Discard this sheet and load a new negative?')) return
  let input
  try { input = /\.hdr$/i.test(file.name) ? decodeHDR(await file.arrayBuffer()) : await createImageBitmap(file) }
  catch { notice('Could not open that file', 'Choose a JPEG, PNG, WebP, AVIF or Radiance HDR image.'); return }
  await load(input, file.name)
}
$('open').onclick = () => $('file').click()
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; open(f) }
bench.ondragover = e => e.preventDefault()
bench.ondrop = e => { e.preventDefault(); open(e.dataTransfer.files[0]) }
for (const id of ['film', 'paper', 'format']) $(id).onchange = async () => {
  const old = settings.format
  settings = { ...settings, format: $('format').value }
  if (await prepare('Developing the film', () => engine.restock(options()))) { if (id !== 'paper') misfocus() }
  else settings = { ...settings, format: old }
}
$('carrier').onchange = () => filter()
$('stock').onchange = () => { settings = { ...settings, color: $('stock').value === 'color' }; refresh() }
$('grade').onchange = () => { settings = { ...settings, grade: Number($('grade').value) }; touched() }

// ---- Frame loop ----------------------------------------------------------------
function integrate() {
  // Latent light is invisible, so the integral may trail the hand by a few
  // frames. Never let it hold up the picture.
  if (!pending.length || gpuJobs > 1) return
  let budget = run ? 24 : 80
  while (pending.length && budget > 0) budget -= engine.expose(...pending.shift())
  engine.flush()
  gpuJobs++; engine.device.queue.onSubmittedWorkDone().then(() => gpuJobs--)
}
function overlay() {
  const t = selected !== null && stage === 'bench' && !strip ? motion.tools[selected] : null
  const show = !!t && t.z > .004
  $('guides').style.display = show ? '' : 'none'
  chip.hidden = !t
  if (t) {
    const a = screen([t.x, t.y, t.z]), b = screen([t.x, t.y, 0])
    for (const [k, v] of [['x1', a.x], ['y1', a.y], ['x2', b.x], ['y2', b.y]]) $('drop').setAttribute(k, v)
    $('foot').setAttribute('cx', b.x); $('foot').setAttribute('cy', b.y)
    chip.textContent = Math.round(t.z * 250) + ' mm'
    chip.style.transform = `translate(${limit(a.x + 10, 4, size.width - 70)}px,${limit(a.y - 24, 4, size.height - 24)}px)`
  }
  if (!$('bands').hidden) [...$('bands').children].forEach((b, i) => {
    const q = screen([(i + .5) / 5 - .5, .5 / settings.aspect + .035, 0])
    b.style.transform = `translate(${q.x}px,${q.y}px) translate(-50%,0)`
  })
}
let slow = 12, drawing = 0
function frame(now) {
  requestAnimationFrame(frame)
  if (!scene) return
  const gap = now - last, dt = Math.min(1.2, Math.max(0, gap / 1000)); last = now
  let animate = lightRoom(dt)
  for (const key of keys) {
    [view[key], viewSpeed[key]] = settle(view[key], viewSpeed[key], viewGoal[key], viewRate, dt)
    if (Math.abs(view[key] - viewGoal[key]) > 1e-4) animate = true
  }
  // The timer runs in real time through a slow frame. Only a suspended page
  // pauses it, because nobody could have been shading the paper.
  if (now - clock > 2500) { if (run && !strip) stop(); clock = now - 100 }
  for (let i = 0; clock + stepMS <= now; i++) {
    clock += stepMS
    if (i % 4 === 0) follow()
    if (motion.step()) animate = true
    if (run && !strip && (i & 1 || clock >= run.end)) {
      run.sample(clock, state())
      if (clock >= run.end) stop()
    }
  }
  stepStrip(dt)
  if (run && !strip) { pending.push(...run.take()); $('time').value = Math.max(0, (run.end - clock) / 1000).toFixed(1); $('info').textContent = `Exposed ${(total + run.seconds).toFixed(1)} s` }
  if (strip?.on) $('time').value = Math.max(0, (strip.until - clock) / 1000).toFixed(1)
  if (!busy) integrate()
  if (refilter && !run && !pending.length && !busy && gpuJobs < 2) filter()
  if (stage === 'wet' && !busy) {
    if (!pending.length) progress = Math.min(1, progress + dt * Number($('speed').value) / developSeconds)
    $('fill').value = progress
    engine.develop({ ...state(), progress }, false); animate = true
    if (progress >= 1) finish()
  } else if (stage === 'fixed' && fixing < 1) {
    fixing = Math.min(1, fixing + dt / fixSeconds); $('fill').value = fixing; animate = true
    if (fixing === 1) refresh()
  }
  dirty ||= animate
  if (!dirty || drawing || !engine.negative.glow) return
  dirty = false
  const s = stage === 'bench' || stage === 'load' ? state() : { ...state(), ...flat, tools: [] }
  if (strip) {
    s.strip = strip.i ? strip.i / 5 : -1
    s.tools = [...s.tools]; s.tools[cover] = { x: strip.x - .51, y: 0, z: .012, scale: 3.4 * Math.max(1, 1 / settings.aspect), angle: 0 }
    s.tools[cover].x = strip.x - .15 * s.tools[cover].scale
  }
  scene.draw(view, pack(), s, room)
  overlay()
  drawing++
  const sent = performance.now()
  engine.device.queue.onSubmittedWorkDone().then(() => {
    drawing--
    if (gap > 90) return // a throttled page says nothing about the GPU
    // Trade sharpness for smooth hands when the GPU cannot keep up.
    slow = slow * .92 + (performance.now() - sent) * .08
    if (slow > 25 && quality > .55) { quality -= .1; slow = 16 } else if (slow < 11 && quality < 1 && !run) { quality = Math.min(1, quality + .05); slow = 14 }
  })
}

async function main() {
  engine = await createEngine()
  engine.device.lost.then(info => { if (info.reason !== 'destroyed') notice('The graphics device was lost', 'Reload the page to continue. Saved prints are safe.') })
  engine.device.addEventListener('uncapturederror', e => console.error(e.error.message))
  new ResizeObserver(resize).observe(bench); resize()
  const s = createScene(engine, canvas)
  await s.ready; scene = s
  await load(await sample(engine.device), 'Lake at first light')
}
requestAnimationFrame(frame)
refresh()
main().catch(error => { console.error(error); busy = false; $('wait').hidden = true; notice('The darkroom could not open', error.message || String(error)) })
