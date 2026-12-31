// Twigs and leaves to hold in the light. Lengths are paper widths (250 mm).
//
// Each plant is a list of twigs and leaves in three layers, some millimetres
// apart, so that parts of one shadow are sharper than others. Leaves and twigs
// are often thinner than the blur of the lens opening. A distance to the edge
// is not enough then, so the outline is averaged over discs of many sizes once,
// at the start, and every later look-up is exact for the nearest two sizes.
export const span = .9        // side of the square which holds a plant
export const texels = 1024
export const firstKind = 11 // 9 and 10 are the colour filters and the cel
const unit = span / texels, first = 2 * unit, levels = 8 // smallest disc, and octaves

// Numbers that look random but are the same every time.
const dice = seed => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const twig = (a, b, ra, rb, layer) => ({ a, b, ra, rb, layer, leaf: 0 })
const leaf = (a, angle, length, wide, bend, layer, tone) => ({ a, b: [a[0] + Math.cos(angle) * length, a[1] + Math.sin(angle) * length], ra: wide / 2, rb: bend, layer, leaf: tone })

// A bare branch: every fork is thinner than the one before.
function bare() {
  const r = dice(11), list = []
  const grow = (x, y, angle, length, wide, depth, layer) => {
    const parts = 4
    for (let i = 0; i < parts; i++) {
      angle += (r() - .5) * (depth ? .34 : .5)
      const nx = x + Math.cos(angle) * length / parts, ny = y + Math.sin(angle) * length / parts, thin = Math.max(.0011, wide * (1 - .12 * (i + 1)))
      list.push(twig([x, y], [nx, ny], Math.max(.0011, wide * (1 - .12 * i)), thin, layer))
      if (depth < 3) {
        const side = (i + depth) % 2 ? 1 : -1
        grow(nx, ny, angle + side * (.55 + r() * .45), length * (.42 + r() * .2) * (1 - i * .06), thin * .6, depth + 1, depth ? layer : (i % 2) * 2)
      }
      x = nx; y = ny
    }
    // A bud at every tip.
    list.push(leaf([x, y], angle, .011, .0045, 0, layer, .4))
  }
  grow(-.27, .04, -.1, .4, .0062, 0, 1)
  return list
}
// A spray of beech: leaves by turns left and right of a zigzag twig.
function spray() {
  const r = dice(5), list = []
  const shoot = (x, y, angle, count, step, size, wide) => {
    for (let i = 0; i < count; i++) {
      const side = i % 2 ? 1 : -1, way = angle + side * .2 + (r() - .5) * .12
      const nx = x + Math.cos(way) * step, ny = y + Math.sin(way) * step, k = 1 - .45 * i / count
      list.push(twig([x, y], [nx, ny], wide * k, wide * (k - .4 / count), 1))
      const out = way + side * (.72 + r() * .3), stem = .007, sx = nx + Math.cos(out) * stem, sy = ny + Math.sin(out) * stem
      const long = size * (.8 + .35 * r()) * (1 - .3 * (i / count) ** 2)
      list.push(twig([nx, ny], [sx, sy], .0011, .0009, 1))
      list.push(leaf([sx, sy], out - side * .12, long, long * (.52 + .1 * r()), side * (.05 + .1 * r()), Math.floor(r() * 3), .35 + .65 * r()))
      x = nx; y = ny; angle += (r() - .5) * .1
    }
    list.push(leaf([x, y], angle, size * .8, size * .42, .05, 2, .8))
    return [x, y]
  }
  shoot(-.29, .04, -.1, 9, .052, .098, .0036)
  shoot(-.19, .03, -.82, 4, .046, .082, .0024)
  shoot(-.09, .015, .72, 4, .046, .082, .0024)
  shoot(.03, .0, -.72, 3, .044, .074, .002)
  return list
}
// A frond of sword fern.
function frond() {
  const r = dice(23), list = [], n = 30
  let x = -.3, y = .06, angle = -.32
  for (let i = 0; i < n; i++) {
    const step = .021 * (1 - .35 * i / n), nx = x + Math.cos(angle) * step, ny = y + Math.sin(angle) * step, t = i / n
    list.push(twig([x, y], [nx, ny], .0028 * (1 - .75 * t), .0028 * (1 - .75 * (t + 1 / n)), 1))
    const long = .125 * Math.min(1, .35 + t * 3.2) * (1 - t ** 1.7) + .008
    if (i > 2) for (const side of [-1, 1]) {
      list.push(leaf([nx, ny], angle + side * (1.32 - .5 * t + .07 * (r() - .5)), long * (.95 + .1 * r()), Math.min(.0155, long * .3), side * -.09, side < 0 ? 0 : 2, .4 + .5 * r()))
    }
    x = nx; y = ny; angle += .021
  }
  list.push(leaf([x, y], angle, .02, .007, 0, 1, .7))
  return list
}
const mm = v => v / 250
// layers: how high each layer lies above the lowest, at scale 1.
export const plants = [
  { id: 'branch', label: 'Branch', parts: bare(), layers: [0, 4, 8].map(mm) },
  { id: 'leaves', label: 'Leaves', parts: spray(), layers: [0, 6, 14].map(mm) },
  { id: 'fern', label: 'Fern', parts: frond(), layers: [0, 2.5, 6].map(mm) },
]

// Signed distance to one part, negative inside. A leaf is the lens between two
// arcs, bent along its middle.
export function part(q, x, y) {
  const dx = q.b[0] - q.a[0], dy = q.b[1] - q.a[1], l = Math.hypot(dx, dy), px = x - q.a[0], py = y - q.a[1]
  let u = (px * dx + py * dy) / l, v = (py * dx - px * dy) / l
  if (!q.leaf) { const t = Math.max(0, Math.min(1, u / l)); return Math.hypot(u - t * l, v) - (q.ra + (q.rb - q.ra) * t) }
  const h = l / 2, s = Math.max(-1.3, Math.min(1.3, (u - h) / h))
  v = Math.abs(v - q.rb * l * (1 - s * s)); u = Math.abs(u - h)
  const d = (h * h - q.ra * q.ra) / (2 * q.ra)
  return (u - h) * d > v * h ? Math.hypot(u - h, v) : Math.hypot(u, v + d) - (d + q.ra)
}
export const boundsOf = plant => {
  let b = [9, 9, -9, -9]
  for (const q of plant.parts) for (const [x, y] of [q.a, q.b]) { const w = q.leaf ? q.ra : Math.max(q.ra, q.rb); b = [Math.min(b[0], x - w), Math.min(b[1], y - w), Math.max(b[2], x + w), Math.max(b[3], y + w)] }
  return b.map(v => Number(v.toFixed(4)))
}
export const plantDistance = (kind, x, y) => plants[kind - firstKind].parts.reduce((d, q) => Math.min(d, part(q, x, y)), 1e3)

const n = v => { const s = String(Number(v.toFixed(7))); return /[.e]/.test(s) ? s : s + '.0' }
// Whoever includes this supplies the two textures and their sampler:
// plantEdge (distance in three layers, and tone) and plantSoft.
export const plantWGSL = /* wgsl */`
fn plantLayers(kind: i32) -> vec3f { return array<vec3f,${plants.length}>(${plants.map(p => `vec3f(${p.layers.map(n)})`).join(',')})[kind-${firstKind}]; }
fn plantAt(kind: i32, p: vec2f) -> vec4f { return textureSampleLevel(plantEdge,plantSmp,p/${n(span)}+.5,kind-${firstKind},0.0); }
// Share of a disc of radius r around p which the plant covers, in one layer.
fn plantCover(kind: i32, layer: i32, p: vec2f, r: f32) -> f32 {
  let uv = p/${n(span)}+.5; let out = max(abs(uv.x-.5),abs(uv.y-.5));
  if (out > .5) { return 0.0; }
  let plant = kind-${firstKind}; let k = r/${n(first)};
  let sharp = 1.0-smoothstep(.5,1.0,k); var share = 0.0;
  if (sharp > 0.0) { share = sharp*hidden(-textureSampleLevel(plantEdge,plantSmp,uv,plant,0.0)[layer]/r); }
  if (sharp < 1.0) {
    let step = clamp(2.0*log2(max(1.0,k)),0.0,${levels * 2 - 1.001}); let i = i32(step); let f = clamp(k*k*exp2(-f32(i))-1.0,0.0,1.0);
    let a = textureSampleLevel(plantSoft,plantSmp,uv,plant*2+(i&1),f32(i/2))[layer];
    let b = textureSampleLevel(plantSoft,plantSmp,uv,plant*2+((i+1)&1),f32((i+1)/2))[layer];
    share += (1.0-sharp)*mix(a,b,f);
  }
  return share*(1.0-smoothstep(.46,.5,out));
}
// The same in one look-up for all layers together. For the light of the room and
// the beam in the air, which are only seen on screen.
fn plantGlance(kind: i32, p: vec2f, r: f32) -> f32 {
  let uv = p/${n(span)}+.5; let out = max(abs(uv.x-.5),abs(uv.y-.5));
  if (out > .5) { return 1.0; }
  let a = 1.0-textureSampleLevel(plantSoft,plantSmp,uv,(kind-${firstKind})*2,clamp(log2(max(1.0,r/${n(first)})),0.0,${levels - 1}.0)).rgb;
  return mix(a.x*a.y*a.z,1.0,smoothstep(.46,.5,out));
}
`

// ---- The textures, made once --------------------------------------------------
const drawCode = /* wgsl */`
struct Part { line: vec4f, more: vec4f } // from, to; two radii (or half width and bend), layer, tone
@group(0) @binding(0) var<storage,read> parts: array<Part>;
@group(0) @binding(1) var dest: texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(2) var<uniform> which: vec4u; // first, number, plant
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = ((vec2f(id.xy)+.5)/${n(texels)}-.5)*${n(span)};
  var d = vec3f(1e3); var tone = .3; var top = -1.0;
  for (var i=which.x; i<which.x+which.y; i++) {
    let q = parts[i]; let way = q.line.zw-q.line.xy; let l = length(way); let e = way/l; let o = p-q.line.xy;
    var u = dot(o,e); var v = e.x*o.y-e.y*o.x; var s = 0.0; var shade = .3;
    if (q.more.w == 0.0) { let t = saturate(u/l); s = length(vec2f(u-t*l,v))-mix(q.more.x,q.more.y,t); }
    else {
      let h = l*.5; let c = clamp((u-h)/h,-1.3,1.3); v -= q.more.y*l*(1.0-c*c); let side = abs(v); let along = abs(u-h);
      let k = (h*h-q.more.x*q.more.x)/(2.0*q.more.x);
      s = select(length(vec2f(along,side+k))-(k+q.more.x),length(vec2f(along-h,side)),(along-h)*k > side*h);
      // Midrib and side veins, for the eye only.
      let rib = exp(-pow(side/.0011,2.0)); let vein = pow(.5+.5*cos((u-side*.9)*6.2832/(l*.085)),14.0)*smoothstep(.0,.004,side);
      shade = q.more.w*(.75+.25*cos(c*1.4))+.28*rib+.12*vein*step(.03,l);
    }
    let layer = i32(q.more.z); d[layer] = min(d[layer],s);
    if (s < .0008 && q.more.z >= top) { top = q.more.z; tone = shade; }
  }
  textureStore(dest,id.xy,which.z,vec4f(d,tone));
}`
const coverCode = /* wgsl */`
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dest))) { return; }
  textureStore(dest,id.xy,saturate(.5-textureLoad(source,id.xy,0)/${n(unit)}));
}`
const halveCode = /* wgsl */`
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dest))) { return; }
  let q = id.xy*2u; textureStore(dest,id.xy,.25*(textureLoad(source,q,0)+textureLoad(source,q+vec2u(1,0),0)+textureLoad(source,q+vec2u(0,1),0)+textureLoad(source,q+1u,0)));
}`
const discCode = radius => /* wgsl */`
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(dest)); let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  var total = vec4f(0); var weight = 0.0;
  for (var j=-${Math.ceil(radius)}; j<=${Math.ceil(radius)}; j++) { for (var i=-${Math.ceil(radius)}; i<=${Math.ceil(radius)}; i++) {
    let w = saturate(${n(radius)}+.5-length(vec2f(f32(i),f32(j)))); let q = p+vec2i(i,j); weight += w;
    if (w > 0.0 && all(q >= vec2i(0)) && all(q < size)) { total += w*textureLoad(source,q,0); }
  }}
  textureStore(dest,p,total/weight);
}`
// The pixels of the picture and the look-up between them blur it by as much as
// a disc of one pixel. The discs are that much smaller.
export function drawPlants({ device, compute, texture, uniform, buffer }) {
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
  const make = (label, layers, mips) => device.createTexture({ label, size: [texels, texels, layers], format: 'rgba16float', mipLevelCount: mips, usage })
  const edge = make('Plants', plants.length, 1), soft = make('Plants out of focus', plants.length * 2, levels), trash = []
  const list = plants.flatMap(p => p.parts), parts = buffer(new Float32Array(list.flatMap(q => [...q.a, ...q.b, q.ra, q.rb, q.layer, q.leaf])))
  const flat = (t, layer, mip = 0) => t.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: mip, mipLevelCount: 1 })
  trash.push(parts)
  let from = 0
  plants.forEach((p, i) => {
    const encoder = device.createCommandEncoder(), at = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    device.queue.writeBuffer(at, 0, new Uint32Array([from, p.parts.length, i, 0])); from += p.parts.length; trash.push(at)
    compute(encoder, 'Draw plant', drawCode, [parts, edge.createView({ dimension: '2d-array' }), at], texels, texels)
    let cover = texture(texels, texels); trash.push(cover)
    compute(encoder, 'Cover', coverCode, [flat(edge, i), cover], texels, texels)
    for (let l = 0; l < levels; l++) {
      const size = texels >> l
      for (const half of [0, 1]) compute(encoder, 'Average over the lens', discCode(Math.sqrt((first / unit * Math.SQRT2 ** half) ** 2 - 1)), [cover, flat(soft, i * 2 + half, l)], size, size)
      if (l + 1 < levels) { const next = texture(size >> 1, size >> 1); trash.push(next); compute(encoder, 'Halve', halveCode, [cover, next], size >> 1, size >> 1); cover = next }
    }
    device.queue.submit([encoder.finish()])
  })
  device.queue.onSubmittedWorkDone().then(() => trash.forEach(t => t.destroy()))
  return { edge, soft }
}
