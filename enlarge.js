// Cleans a photograph and enlarges it, before it meets the film.
//
// The network is Real-ESRGAN's small general model (realesr-general-x4v3, by
// Xintao Wang and others, BSD-3-Clause; see models/LICENSE.txt): 34 layers of
// 3 × 3 convolutions with 64 channels, enlarging four times. The shaders were
// written for this project. The network works on encoded values, as it was
// trained. All averages between pixels are made in linear light.
//
// Cleaning and new detail can be had separately. A large photograph which is only
// cleaned has detail of its own: the network sees a reduced copy, and what the
// photograph holds beyond that is put back where it rises above the noise, which
// is measured in the photograph itself.

const layers = 34, features = 64, taps = 9
// A result depends on the 34 pixels around it. Tiles overlap by that much, so
// they join without a seam.
const widest = 632
export const margin = 36
// The network cleans and enlarges at once. Both are taken apart again: what it
// changes at the size of the photograph is the cleaning, and what lies beyond the
// photograph's own pixels is the detail.
// To clean alone, photographs over `reach` are shown to it reduced to `reduced`.
// Detail is only added below `roomy`, where the negative has room for it.
export const reach = 1600, reduced = 1200, roomy = 3000
// What is left of the texture which the network takes away, in brightness and in
// colour, and how far detail must rise above the noise to stay as it is. Coloured
// specks look like a fault. Fine texture in the greys looks like skin and cloth.
export const strengths = { off: { grey: 1, colour: 1, over: 0 }, light: { grey: .55, colour: .2, over: .6 }, strong: { grey: 0, colour: 0, over: 2.5 } }
const newDetail = .85 // share of the detail. All of it looks drawn
export const addsDetail = (width, height, detail) => !!detail && Math.max(width, height) < roomy
const span = l => [l ? features : 4, l < layers - 1 ? features : 48]
// Where each layer starts among the weights, in vec4.
export function layout() {
  let at = 0
  return Array.from({ length: layers }, (_, l) => {
    const [n, m] = span(l), kernel = at, bias = kernel + m / 4 * taps * n
    const slope = bias + m / 4
    at = slope + (l < layers - 1 ? m / 4 : 0)
    return { kernel, bias, slope, end: at }
  })
}
export const weightCount = layout().at(-1).end * 4
const read = new Float32Array(65536).map((_, h) => {
  const e = h >> 10 & 31, f = h & 1023, v = e ? (1 + f / 1024) * 2 ** (e - 15) : f / 2 ** 24
  return h & 32768 ? -v : v
})
export const unpack = halves => Float32Array.from(halves, h => read[h])

// Groups of four channels which one invocation works out. They must divide the
// 16 or 12 groups of the layer.
const lanes = m => m === 48 ? 6 : 8
const convCode = (l, at) => {
  const [n, m] = span(l), last = l === layers - 1, g = n / 4, w = lanes(m)
  const each = f => Array.from({ length: w }, (_, i) => f(i)).join('\n')
  return `
@group(0) @binding(0) var<storage,read> source: array<vec4f>;
@group(0) @binding(1) var<storage,read_write> dest: array<vec4f>;
@group(0) @binding(2) var<storage,read> weights: array<vec4f>;
@group(0) @binding(3) var<uniform> size: vec4u;
@group(0) @binding(4) var<uniform> band: vec4u;
fn kernel(o: u32, t: u32, i: u32) -> mat4x4f {
  let k = ${at.kernel}u+((o*${taps}u+t)*${g}u+i)*4u;
  return mat4x4f(weights[k],weights[k+1u],weights[k+2u],weights[k+3u]);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(0,band.x,0);
  if (any(id.xy >= size.xy)) { return; }
  let first = id.z*${w}u;
${each(i => `  var s${i} = weights[${at.bias}u+first+${i}u];`)}
  for (var t=0u; t<9u; t++) {
    let q = vec2i(id.xy)+vec2i(i32(t%3u),i32(t/3u))-1;
    if (any(q < vec2i(0)) || any(q >= vec2i(size.xy))) { continue; }
    let base = (u32(q.y)*size.x+u32(q.x))*${g}u;
    for (var i=0u; i<${g}u; i++) {
      let v = source[base+i];
${each(i => `      s${i} += kernel(first+${i}u,t,i)*v;`)}
    }
  }
  let here = (id.y*size.x+id.x)*${m / 4}u+first;
${each(i => last ? `  dest[here+${i}u] = s${i};`
    : `  dest[here+${i}u] = max(s${i},vec4f())+weights[${at.slope}u+first+${i}u]*min(s${i},vec4f());`)}
}`
}
const fetchCode = `
@group(0) @binding(0) var photo: texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> dest: array<vec4f>;
@group(0) @binding(2) var<uniform> size: vec4u;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= size.xy)) { return; }
  let q = clamp(vec2i(id.xy)+vec2i(size.zw),vec2i(0),vec2i(textureDimensions(photo))-1);
  dest[id.y*size.x+id.x] = vec4f(textureLoad(photo,q,0).rgb,0);
}`
const colour = `
fn light(v: vec3f) -> vec3f { return sign(v)*select(abs(v)/12.92,pow((abs(v)+.055)/1.055,vec3f(2.4)),abs(v)>vec3f(.04045)); }
fn code(v: vec3f) -> vec3f { return select(v*12.92,1.055*pow(max(v,vec3f(1e-6)),vec3f(1.0/2.4))-.055,v>vec3f(.0031308)); }`
// Plain change of size. Reduces light, enlarges encoded values without ringing.
const sizeCode = `
@group(0) @binding(0) var photo: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
${colour}
fn lanczos(x: f32, a: f32) -> f32 {
  if (abs(x) < 1e-4) { return 1.0; } if (abs(x) >= a) { return 0.0; }
  let t = 3.14159265*x; return a*sin(t)*sin(t/a)/(t*t);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dest))) { return; }
  let full = vec2i(textureDimensions(photo)); let scale = vec2f(full)/vec2f(textureDimensions(dest));
  let pos = (vec2f(id.xy)+.5)*scale-.5; let origin = vec2i(floor(pos));
  let less = max(scale.x,scale.y) > 1.02; let a = select(3.0,2.0,less);
  let wide = max(scale,vec2f(1)); let reach = vec2i(ceil(wide*a));
  var total = vec3f(0); var weight = 0.0; var low = vec3f(9); var high = vec3f(-9);
  for (var j=1-reach.y; j<=reach.y; j++) { for (var i=1-reach.x; i<=reach.x; i++) {
    let q = origin+vec2i(i,j); let v = textureLoad(photo,clamp(q,vec2i(0),full-1),0).rgb;
    let d = (vec2f(q)-pos)/wide; let w = lanczos(d.x,a)*lanczos(d.y,a);
    total += select(v,light(v),less)*w; weight += w;
    if (i>=0&&i<=1&&j>=0&&j<=1) { low = min(low,v); high = max(high,v); }
  }}
  let v = total/weight; let slack = (high-low)*.12;
  textureStore(dest,id.xy,vec4f(select(clamp(v,low-slack,high+slack),clamp(code(v),vec3f(0),vec3f(1)),less),1));
}`
// Difference between photograph and network, averaged over blocks, with the
// brightness there. Its quiet blocks hold nothing but noise.
export const block = 16
const surveyCode = `
@group(0) @binding(0) var photo: texture_2d<f32>;
@group(0) @binding(1) var clean: texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> dest: array<vec2f>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let blocks = textureDimensions(photo)/${block}u;
  if (any(id.xy >= blocks)) { return; }
  var total = vec2f(0);
  for (var j=0u; j<${block}u; j++) { for (var i=0u; i<${block}u; i++) {
    let p = id.xy*${block}u+vec2u(i,j); let v = textureLoad(photo,p,0).rgb; let d = v-textureLoad(clean,p,0).rgb;
    total += vec2f(dot(d,d),dot(v,vec3f(.3,.6,.1)));
  }}
  dest[id.y*blocks.x+id.x] = total/${block * block}.0;
}`
// k: the noise at eight brightnesses, then the texture to keep in brightness and
// colour, how far detail must rise above the noise (0 where the network saw every
// pixel), and the share of new detail.
const joinCode = `
@group(0) @binding(0) var photo: texture_2d<f32>;
@group(0) @binding(1) var clean: texture_2d<f32>;
@group(0) @binding(2) var full: texture_2d<f32>;
@group(0) @binding(3) var dest: texture_storage_2d<rgba16float,write>;
@group(0) @binding(4) var<uniform> k: array<vec4f,3>;
fn noise(i: i32) -> f32 { let n = clamp(i,0,7); return k[n/4][n%4]; }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dest);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let base = textureLoad(photo,p,0).rgb; var v = textureLoad(clean,p,0).rgb;
  let lost = base-v; let grey = vec3f(dot(lost,vec3f(.3,.6,.1))); let left = grey*k[2].x+(lost-grey)*k[2].y;
  let detail = (textureLoad(full,p,0).rgb-v)*k[2].w;
  if (k[2].z > 0.0) {
    var energy = 0.0; var weight = 0.0;
    for (var j=-2; j<=2; j++) { for (var i=-2; i<=2; i++) {
      let q = clamp(p+vec2i(i,j),vec2i(0),vec2i(size)-1); let d = textureLoad(photo,q,0).rgb-textureLoad(clean,q,0).rgb;
      let w = exp(-f32(i*i+j*j)*.25); energy += w*dot(d,d); weight += w;
    }}
    let at = clamp(dot(v,vec3f(.3,.6,.1)),0.0,1.0)*8.0-.5; let n = mix(noise(i32(floor(at))),noise(i32(floor(at))+1),fract(at));
    v += mix(left,lost,max(0.0,1.0-k[2].z*n*weight/max(1e-9,energy)));
  } else { v += left; }
  v += detail;
  // White stays white: the film chain reads from it where the camera gave up.
  textureStore(dest,p,vec4f(clamp(mix(v,base,smoothstep(vec3f(.96),vec3f(.995),base)),vec3f(0),vec3f(1)),1));
}`
// The noise at eight brightnesses, from the quiet quarter of the blocks there.
export function noiseCurve(blocks) {
  const bins = Array.from({ length: 8 }, () => [])
  for (let i = 0; i < blocks.length; i += 2) bins[Math.max(0, Math.min(7, Math.floor(blocks[i + 1] * 8)))].push(blocks[i])
  const total = blocks.length / 2, curve = bins.map(b => b.length < Math.max(8, total * .004) ? null : b.sort((x, y) => x - y)[b.length >> 2])
  return curve.map((v, i) => {
    for (let d = 0; v == null && d < 8; d++) v = curve[i - d] ?? curve[i + d]
    return v ?? 0
  })
}
// Reads the 4 × 4 pixels which each input pixel became, at the size wanted.
const placeCode = `
@group(0) @binding(0) var<storage,read> source: array<vec4f>;
@group(0) @binding(1) var photo: texture_2d<f32>;
@group(0) @binding(2) var dest: texture_storage_2d<rgba16float,write>;
@group(0) @binding(3) var<uniform> size: vec4u;
@group(0) @binding(4) var<uniform> area: vec4u;
fn at(p: vec2i) -> vec3f {
  let q = clamp(p-vec2i(size.zw)*4,vec2i(0),vec2i(size.xy)*4-1); let cell = q/4; let sub = q%4;
  let n = u32(sub.y*4+sub.x); let k = (u32(cell.y)*size.x+u32(cell.x))*12u;
  let v = vec3f(source[k+n/4u][n%4u],source[k+4u+n/4u][n%4u],source[k+8u+n/4u][n%4u]);
  return v+textureLoad(photo,clamp(p>>vec2u(2u),vec2i(0),vec2i(textureDimensions(photo))-1),0).rgb;
}
${colour}
fn lanczos(x: f32) -> f32 {
  if (abs(x) < 1e-4) { return 1.0; } if (abs(x) >= 2.0) { return 0.0; }
  let t = 3.14159265*x; return 2.0*sin(t)*sin(t*.5)/(t*t);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= area.zw)) { return; }
  let p = id.xy+area.xy;
  let scale = vec2f(textureDimensions(photo)*4u)/vec2f(textureDimensions(dest));
  let pos = (vec2f(p)+.5)*scale-.5;
  if (all(abs(scale-1.0) < vec2f(1e-4))) { textureStore(dest,p,vec4f(at(vec2i(p)),1)); return; }
  let wide = max(scale,vec2f(1)); let reach = vec2i(ceil(wide*2.0)); let origin = vec2i(floor(pos));
  var total = vec3f(0); var weight = 0.0;
  for (var j=1-reach.y; j<=reach.y; j++) { for (var i=1-reach.x; i<=reach.x; i++) {
    let q = origin+vec2i(i,j); let d = (vec2f(q)-pos)/wide; let w = lanczos(d.x)*lanczos(d.y);
    total += light(at(q))*w; weight += w;
  }}
  textureStore(dest,p,vec4f(code(total/weight),1));
}`

export function createEnlarger(kit) {
  const { device, texture, compute, uniform } = kit, plan = layout()
  let ready
  // Fetched when a photograph first needs it.
  const make = (label, code) => device.createComputePipelineAsync({ label, layout: 'auto', compute: { module: device.createShaderModule({ label, code }), entryPoint: 'main' } })
  const prepare = () => ready ??= (async () => {
    const [file, list] = await Promise.all([fetch(new URL('./models/realesr-general-x4v3.bin', import.meta.url), { cache: 'no-cache' }),
      Promise.all([make('Read photograph', fetchCode), make('Place enlargement', placeCode), ...plan.map((at, l) => make(`Layer ${l}`, convCode(l, at)))])])
    const halves = file.ok && new Uint16Array(await file.arrayBuffer())
    if (halves?.length !== weightCount) throw new Error('The model that cleans photos could not be loaded. Try again, or set Clean up to Off.')
    const weights = device.createBuffer({ label: 'Network', size: weightCount * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
    device.queue.writeBuffer(weights, 0, unpack(halves))
    return [weights, ...list]
  })().catch(error => { ready = null; throw error })

  // pace.slice: milliseconds of GPU time to take at once. pace.wait: called in
  // between, so that the page can draw or hold the work up.
  let speed = 8000 // pixels of one layer in a millisecond
  async function network(photo, width, height, { slice = 40, wait, progress } = {}) {
    const [weights, read, place, ...convs] = await prepare()
    const dest = texture(width, height, { label: 'Network', usage: GPUTextureUsage.COPY_SRC })
    const nx = Math.ceil(photo.width / widest), ny = Math.ceil(photo.height / widest)
    const cw = Math.ceil(photo.width / nx), ch = Math.ceil(photo.height / ny), w = cw + margin * 2, h = ch + margin * 2
    const buffers = [0, 1].map(() => device.createBuffer({ label: 'Features', size: w * h * features * 4, usage: GPUBufferUsage.STORAGE }))
    const [size, area, band] = [0, 1, 2].map(() => device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }))
    const group = (p, list) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: list.map((r, binding) => ({ binding, resource: r instanceof GPUTexture ? r.createView() : { buffer: r } })) })
    const run = (p, g, x, y, z = 1) => {
      const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass()
      pass.setPipeline(p); pass.setBindGroup(0, g); pass.dispatchWorkgroups(Math.ceil(x / 8), Math.ceil(y / 8), z); pass.end()
      device.queue.submit([encoder.finish()])
    }
    const first = group(read, [photo, buffers[0], size]), final = group(place, [buffers[layers % 2], photo, dest, size, area])
    const steps = convs.map((p, l) => group(p, [buffers[l % 2], buffers[1 - l % 2], weights, size, band]))
    let used = 0, since = performance.now()
    const rest = async () => {
      await device.queue.onSubmittedWorkDone()
      const ms = performance.now() - since
      if (used > w * 64) speed = Math.max(500, Math.min(60000, speed * Math.max(.5, Math.min(2, used / Math.max(1, ms) / speed)) ** .5))
      await wait?.(); used = 0; since = performance.now()
    }
    try {
      for (let n = 0; n < nx * ny; n++) {
        const i = n % nx, j = Math.floor(n / nx), x = i * cw, y = j * ch
        const edge = (v, full, size) => Math.min(size, Math.floor(v / full * size))
        const from = [edge(x, photo.width, width), edge(y, photo.height, height)]
        const to = [i === nx - 1 ? width : edge(x + cw, photo.width, width), j === ny - 1 ? height : edge(y + ch, photo.height, height)]
        device.queue.writeBuffer(size, 0, new Int32Array([w, h, x - margin, y - margin]))
        device.queue.writeBuffer(area, 0, new Uint32Array([...from, to[0] - from[0], to[1] - from[1]]))
        run(read, first, w, h)
        for (let l = 0; l < layers; l++) {
          const groups = span(l)[1] / 4 / lanes(span(l)[1])
          for (let row = 0; row < h;) {
            const rows = Math.max(8, Math.min(h - row, Math.floor((slice * speed - used) / w / 8) * 8))
            device.queue.writeBuffer(band, 0, new Uint32Array([row, 0, 0, 0]))
            run(convs[l], steps[l], w, rows, groups)
            row += rows; used += rows * w
            if (used >= slice * speed * .95) await rest()
          }
          progress?.((n + (l + 1) / layers) / nx / ny)
        }
        run(place, final, to[0] - from[0], to[1] - from[1])
      }
      await rest()
      return dest
    } catch (error) { dest.destroy(); throw error } finally { [...buffers, size, area, band].forEach(b => b.destroy()) }
  }

  // photo: a texture of encoded values. Returns one of the size asked for, or
  // null where nothing would change.
  async function enlarge(photo, width, height, { strength = 'off', detail = false, ...pace } = {}) {
    const finer = addsDetail(photo.width, photo.height, detail)
    if (strength === 'off' && !finer) return null
    const { grey, colour: tint, over } = strengths[strength], trash = []
    const once = f => { const e = device.createCommandEncoder(); f(e); device.queue.submit([e.finish()]) }
    const sized = (t, w, h) => { const d = texture(w, h); trash.push(d); once(e => compute(e, 'Change size', sizeCode, [t, d], w, h)); return d }
    const long = Math.max(photo.width, photo.height), large = !finer && long > reach
    try {
      const small = large ? sized(photo, ...[photo.width, photo.height].map(v => Math.max(1, Math.round(v * reduced / long)))) : photo
      const full = await network(small, width, height, pace); trash.push(full)
      const base = sized(photo, width, height)
      // The network's picture with no more than the photograph's own pixels.
      const clean = large ? full : sized(sized(full, photo.width, photo.height), width, height)
      let noise = Array(8).fill(0)
      if (large) {
        const x = Math.floor(width / block), y = Math.floor(height / block), bytes = x * y * 8
        const sums = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
        const back = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
        trash.push(sums, back)
        once(e => { compute(e, 'Measure noise', surveyCode, [base, clean, sums], x, y); e.copyBufferToBuffer(sums, 0, back, 0, bytes) })
        await back.mapAsync(GPUMapMode.READ)
        noise = noiseCurve(new Float32Array(back.getMappedRange()))
      }
      const k = uniform([...noise, grey, tint, large ? over : 0, finer ? newDetail : 0]); trash.push(k)
      const dest = texture(width, height, { label: 'Clean photograph', usage: GPUTextureUsage.COPY_SRC })
      once(e => compute(e, 'Join detail', joinCode, [base, clean, full, dest, k], width, height))
      await device.queue.onSubmittedWorkDone()
      return dest
    } finally { trash.forEach(t => t.destroy()) }
  }
  return { enlarge, network }
}
