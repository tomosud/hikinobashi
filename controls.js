// Round dials: the inner knob is coarse, the outer ring ten times finer.
const limit = (v, a, b) => Math.max(a, Math.min(b, v))
export function dial(host, { label, min, max, value, format, sweep = 1, stops, marks, change }) {
  const engraved = marks?.map((m, i) => {
    const a = (i / (marks.length - 1) - .5) * 300 / 180 * Math.PI
    return `<text x="${50 + Math.sin(a) * 41.4}" y="${50 - Math.cos(a) * 41.4}">${m}</text>`
  }).join('') ?? ''
  const ticks = Array.from({ length: marks ? 0 : 60 }, (_, i) => {
    const a = i / 60 * Math.PI * 2, r = i % 5 ? 45 : 42.5
    return `<path d="M${50 + Math.sin(a) * 47.5} ${50 - Math.cos(a) * 47.5}L${50 + Math.sin(a) * r} ${50 - Math.cos(a) * r}"/>`
  }).join('')
  host.innerHTML = `<svg viewBox="0 0 100 100" tabindex="0" role="slider" aria-label="${label}" aria-valuemin="${min}" aria-valuemax="${max}">
    <defs><linearGradient id="${host.id}-metal" x2=".35" y2="1"><stop stop-color="#3b3b3a"/><stop offset=".45" stop-color="#252524"/><stop offset="1" stop-color="#181817"/></linearGradient></defs>
    <circle class="ring" cx="50" cy="50" r="49"/><g class="ticks">${ticks}</g><g class="marks">${engraved}</g><g class="turned"><circle class="grip" cx="50" cy="50" r="33.4"/><circle class="knob" cx="50" cy="50" r="31.5" fill="url(#${host.id}-metal)"/>
    <path class="mark" d="M50 21.5V31"/></g>${marks ? '' : '<path class="index" d="M50 5.5l-2.6-5h5.2z"/>'}</svg><div><span>${label}</span><output></output></div>`
  const svg = host.firstChild, ring = svg.querySelector('.ticks'), mark = svg.querySelector('.turned'), text = host.querySelector('output')
  let raw = value, now = value, held
  const span = max - min
  const place = v => stops ? stops.reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a) : v
  function show() {
    const v = now, t = (v - min) / span
    mark.setAttribute('transform', `rotate(${(t - .5) * 300} 50 50)`)
    ring.setAttribute('transform', `rotate(${(stops ? t : (raw - min) / span) * 3600 / sweep % 360} 50 50)`)
    text.textContent = format(v)
    svg.setAttribute('aria-valuenow', v); svg.setAttribute('aria-valuetext', format(v))
  }
  // loose: past the clicks, to any place between two stops
  function set(v, quiet, loose) {
    const old = now
    raw = limit(v, min, max); now = loose ? raw : place(raw); show()
    if (!quiet && now !== old) change(now)
  }
  const click = n => set((n > 0 ? stops.find(s => s > now + 1e-6) : stops.findLast(s => s < now - 1e-6)) ?? now)
  const where = e => {
    const r = svg.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2
    return { a: Math.atan2(y, x), fine: Math.hypot(x, y) > r.width * .345 }
  }
  svg.addEventListener('wheel', e => {
    e.preventDefault()
    const n = -Math.sign(e.deltaY || e.deltaX), fine = where(e).fine || e.shiftKey
    if (stops && !fine) click(n)
    else set(now + n * span * (stops ? .01 : fine ? .0015 : .015), false, true)
  }, { passive: false })
  svg.onpointerdown = e => {
    svg.setPointerCapture(e.pointerId); held = where(e); raw = now; e.preventDefault(); svg.focus({ focusVisible: false })
    svg.classList.add('turning'); svg.classList.toggle('fine', held.fine)
  }
  svg.onpointermove = e => {
    if (!held) { svg.classList.toggle('fine', where(e).fine); return }
    const { a } = where(e), d = Math.atan2(Math.sin(a - held.a), Math.cos(a - held.a))
    held.a = a
    // One coarse turn covers the marked arc. The rim needs ten.
    set(raw + d / (Math.PI * 2) * span * 1.2 * (held.fine ? .1 : 1), false, held.fine)
  }
  svg.onlostpointercapture = () => { held = null; raw = now; svg.classList.remove('fine', 'turning'); show() }
  svg.onpointerleave = () => { if (!held) svg.classList.remove('fine') }
  svg.onkeydown = e => {
    const n = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]
    if (!n) return
    e.preventDefault(); e.stopPropagation()
    if (stops && !e.shiftKey) click(n)
    else set(now + n * span * (stops ? .01 : e.shiftKey ? .0015 : .01), false, true)
  }
  show()
  return { set: v => set(v, true, true) }
}

// One pad drives the yellow and magenta filters. x and y are -1 … 1.
export function colorPad(host, change) {
  const dot = host.querySelector('i')
  let x = 0, y = 0
  function set(nx, ny, quiet) {
    x = limit(nx, -1, 1); y = limit(ny, -1, 1)
    dot.style.left = (x + 1) * 50 + '%'; dot.style.top = (1 - y) * 50 + '%'
    if (!quiet) change(x, y)
  }
  let held
  host.onpointerdown = e => { host.setPointerCapture(e.pointerId); held = { x: e.clientX, y: e.clientY, px: x, py: y }; host.focus({ focusVisible: false }) }
  host.onpointermove = e => {
    if (!held) return
    const r = host.getBoundingClientRect(), k = e.altKey || e.shiftKey ? .2 : 1
    set(held.px + (e.clientX - held.x) / r.width * 2 * k, held.py - (e.clientY - held.y) / r.height * 2 * k)
  }
  host.onlostpointercapture = () => { held = null }
  host.ondblclick = () => set(0, 0)
  host.onkeydown = e => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]
    if (e.key === 'Home') set(0, 0)
    else if (d) set(x + d[0] * .025, y + d[1] * .025)
    else return
    e.preventDefault(); e.stopPropagation()
  }
  return { set }
}

// Resolves to the value of the button pressed; Escape means cancel.
export function ask(dialog) {
  return new Promise(resolve => {
    dialog.returnValue = 'cancel'
    dialog.querySelectorAll('.choices button').forEach(b => b.onclick = () => dialog.close(b.value))
    dialog.onclose = () => resolve(dialog.returnValue || 'cancel')
    dialog.showModal()
  })
}
