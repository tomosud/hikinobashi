// The picture which the cel carries at first: a lens with six coloured blades
// over a ribbon, inked and painted like a cel of an animated film. Everything
// around it stays clear.
export async function logo() {
  const w = 2100, h = 1400, c = new OffscreenCanvas(w, h), g = c.getContext('2d')
  const ink = '#15131c', cx = w / 2, cy = 590, R = 500, r = 178
  const line = (width, path) => { g.lineWidth = width; g.strokeStyle = ink; g.stroke(path) }
  const at = (a, d) => [cx + Math.cos(a) * d, cy + Math.sin(a) * d]
  g.lineJoin = g.lineCap = 'round'
  // Ring of the lens, in two tones of paint.
  const ring = new Path2D(); ring.arc(cx, cy, R + 62, 0, 7)
  g.fillStyle = '#f6efdc'; g.fill(ring)
  g.save(); g.clip(ring); g.fillStyle = '#d3c1a0'; const low = new Path2D(); low.rect(0, 0, w, h); low.arc(cx - 46, cy - 60, R + 74, 0, 7); g.fill(low, 'evenodd'); g.restore()
  line(22, ring)
  // Blades. Each has its colour, a painted shadow and a bright edge.
  const paint = [['#e8262b', '#a5122b', '#ff8d7d'], ['#ffc91c', '#e08a0c', '#fff3a6'], ['#26ab45', '#0f7244', '#9ae88c'], ['#19b7d8', '#0b75ab', '#aef3ff'], ['#2b4bd2', '#1c2a8c', '#8fb0ff'], ['#d92a93', '#8c1673', '#ff9fd6']]
  const disc = new Path2D(); disc.arc(cx, cy, R, 0, 7)
  g.save(); g.clip(disc)
  const step = Math.PI / 3, twist = 1.12
  paint.forEach(([base, shade, light], i) => {
    const a = i * step - 1.9, blade = new Path2D(), p = at(a, r), q = at(a + twist, R * 1.25), s = at(a + step + twist, R * 1.25), t = at(a + step, r)
    blade.moveTo(...p); blade.lineTo(...q); blade.arc(cx, cy, R * 1.25, a + twist, a + step + twist); blade.lineTo(...t); blade.closePath()
    g.fillStyle = base; g.fill(blade)
    g.save(); g.clip(blade)
    g.fillStyle = shade; g.beginPath(); g.moveTo(...t); g.lineTo(...s); g.lineTo(...at(a + step * .55 + twist, R * 1.25)); g.quadraticCurveTo(...at(a + step * .72 + .5, R * .62), ...t); g.fill()
    g.strokeStyle = light; g.lineWidth = 20; g.beginPath(); const [ux, uy] = at(a + .16, r + 46), [vx, vy] = at(a + twist * .62 + .13, R * .8); g.moveTo(ux, uy); g.lineTo(vx, vy); g.stroke()
    g.restore(); line(17, blade)
  })
  g.restore(); line(22, disc)
  // The opening lets clear light through. A star stands in it.
  const hole = new Path2D(); paint.forEach((_, i) => hole.lineTo(...at(i * step - 1.9, r))); hole.closePath()
  g.save(); g.globalCompositeOperation = 'destination-out'; g.fill(hole); g.restore(); line(17, hole)
  const star = new Path2D()
  for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 - Math.PI / 2; star[i ? 'quadraticCurveTo' : 'moveTo'](...i ? [cx, cy] : at(a, 128), ...i ? at(a, 128) : []) }
  star.quadraticCurveTo(cx, cy, cx, cy - 128)
  g.fillStyle = '#ffe14a'; g.fill(star); line(11, star)
  // Gleam across the glass.
  g.save(); g.lineWidth = 30; g.strokeStyle = '#fffdf4'; g.beginPath(); g.arc(cx, cy, R - 44, 3.62, 4.16); g.stroke(); g.beginPath(); g.arc(cx, cy, R - 44, 4.27, 4.36); g.stroke(); g.restore()
  // Ribbon with the name, drawn as wide as it has to be on any system.
  const band = new Path2D(`M${cx - 830} 985Q${cx} 1085 ${cx + 830} 985L${cx + 805} 1235Q${cx} 1335 ${cx - 805} 1235Z`)
  for (const k of [-1, 1]) {
    const tail = new Path2D(`M${cx + k * 700} 1040L${cx + k * 1010} 925L${cx + k * 938} 1052L${cx + k * 990} 1172L${cx + k * 690} 1290Z`)
    g.fillStyle = '#a5122b'; g.fill(tail); line(20, tail)
  }
  g.fillStyle = '#e8262b'; g.fill(band)
  g.save(); g.clip(band); g.fillStyle = '#b81530'; g.fill(new Path2D(`M${cx - 830} 1185Q${cx} 1285 ${cx + 830} 1185V1400H${cx - 830}Z`)); g.strokeStyle = '#ff8d7d'; g.lineWidth = 13; g.stroke(new Path2D(`M${cx - 790} 1021Q${cx} 1117 ${cx + 330} 1088`)); g.restore()
  line(22, band)
  const word = 'HIKINOBASHI', wide = 1370
  g.font = '800 172px Bahnschrift, "DIN Alternate", "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'
  const each = [...word].map(l => g.measureText(l).width + 22), k = wide / each.reduce((a, b) => a + b)
  let x = -wide / 2
  ;[...word].forEach((l, i) => {
    const u = x + each[i] * k / 2; x += each[i] * k
    g.save(); g.translate(cx + u, 1161 + 48 * (1 - (u / 830) ** 2) - 28); g.rotate(-u / 830 * .115); g.scale(k, 1)
    g.strokeStyle = ink; g.lineWidth = 30; g.strokeText(l, 5, 8); g.fillStyle = '#fff6df'; g.fillText(l, 0, 0); g.restore()
  })
  return createImageBitmap(c, { premultiplyAlpha: 'none' })
}
