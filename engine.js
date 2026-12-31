// The exposure itself: light integrated on paper, development and output.
import { headTransmission, loadStocks, paperExposure, printWeights } from './film.js'
import { count, wavelengths } from './spectra.js'
import { between, Joiner } from './timeline.js'
import { createKit, mipCount, openDevice } from './gpu.js'
import { createNegative, formats } from './negative.js'
import { isFlat } from './geometry.js'
import { enlarger, frameFloats, inBeam, opticsWGSL, poseFloats, shapes } from './optics.js'

const capacity = 16
const taps = 96
const coarse = 4 // shade is stored per 4 × 4 pixels where shadows are soft

const head = opticsWGSL + /* wgsl */`
struct Batch { count: vec4u, frames: array<Frame,${capacity}> } // frames, cell size, first row
@group(0) @binding(0) var<storage,read> batch: Batch;
var<private> slot = 0u;
fn toolAt(i: i32) -> Tool { return batch.frames[slot].tools[i]; }
`
// While paper and optics rest, light and shade separate: sum the seconds each
// spot stays lit, and multiply by the projected image once at the end.
const shadeCode = head + /* wgsl */`
@group(0) @binding(1) var negative: texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> shade: array<f32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(0,batch.count.z,0);
  let size = vec2f(textureDimensions(negative)); let cell = batch.count.y;
  let dim = vec2u(ceil(size/f32(cell)))+select(0u,1u,cell > 1u);
  if (any(id.xy >= dim)) { return; }
  let uv = select((vec2f(id.xy)+.5)/size,vec2f(id.xy)*f32(cell)/size,cell > 1u); let aspect = size.x/size.y;
  var total = 0.0; var point = vec4f(0);
  for (var i=0u; i<batch.count.x; i++) {
    slot = i; var f = batch.frames[i].pose;
    if (i == 0u) { point = onBoard(uv,aspect,&f); }
    total += f.light.y*visibleAlong(point.xyz,point.xyz,vec3f(0,0,f.lens.x),f.lens.w,.6/size.x,&f,-1,true);
  }
  shade[id.y*dim.x+id.x] += total;
}`
const latentBindings = /* wgsl */`
@group(0) @binding(1) var negative: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var<storage,read_write> latentRG: array<vec2f>;
@group(0) @binding(4) var<storage,read_write> latentB: array<f32>;
fn deposit(at: u32, light: vec4f, colour: f32) {
  let dose = select(vec3f(light.a,0,0),light.rgb,colour > .5);
  latentRG[at] += dose.xy; latentB[at] += dose.z;
}`
const settleCode = head + latentBindings + /* wgsl */`
@group(0) @binding(5) var<storage,read> shade: array<f32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(0,batch.count.z,0);
  let dim = textureDimensions(negative);
  if (any(id.xy >= dim)) { return; }
  let size = vec2f(dim); let aspect = size.x/size.y; let uv = (vec2f(id.xy)+.5)/size;
  var f = batch.frames[0].pose; let cell = batch.count.y;
  var seconds: f32;
  if (cell > 1u) {
    let row = u32(ceil(size.x/f32(cell)))+1u; let q = (vec2f(id.xy)+.5)/f32(cell);
    let i = vec2u(q); let w = fract(q); let k = i.y*row+i.x;
    seconds = mix(mix(shade[k],shade[k+1u],w.x),mix(shade[k+row],shade[k+row+1u],w.x),w.y);
  } else { seconds = shade[id.y*dim.x+id.x]; }
  if (seconds <= 0.0) { return; }
  let point = onBoard(uv,aspect,&f);
  let ray = image(point.xyz,paperNormal(uv,aspect,&f),aspect,&f);
  deposit(id.y*dim.x+id.x,throughLens(negative,smp,ray.uv,ray.radius,1.0/f.lens.y,${taps},0.0)*ray.gain*seconds,f.light.w);
}`
// Moving paper. Every step integrates over the lens and along the path at the
// same time, so a streak is continuous however far the sheet travels.
const movingCode = head + latentBindings + /* wgsl */`
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(0,batch.count.z,0);
  let dim = textureDimensions(negative);
  if (any(id.xy >= dim)) { return; }
  let size = vec2f(dim); let aspect = size.x/size.y; let uv = (vec2f(id.xy)+.5)/size;
  var total = vec4f(0);
  for (var i=0u; i<batch.count.x; i++) {
    slot = i; var f = batch.frames[i].pose; var g = atEnd(f);
    let p = onBoard(uv,aspect,&f); let q = onBoard(uv,aspect,&g);
    let n = paperNormal(uv,aspect,&f);
    let a = image(p.xyz,n,aspect,&f); let b = image(q.xyz,n,aspect,&g);
    let low = min(a.uv,b.uv); let high = max(a.uv,b.uv); let pad = max(a.radius,b.radius)*vec2f(1,aspect)+.002;
    if (any(high < -pad) || any(low > 1.0+pad)) { continue; }
    let path = (b.uv-a.uv)*size; let blur = .5*(a.radius+b.radius)*size.x;
    let taps = clamp(i32(length(path)/1.6+blur*1.5)+1,1,16);
    let gap = max(length(path)/f32(taps)*.8,blur*sqrt(PI/f32(taps))*.8);
    let lod = log2(max(1.0/f.lens.y,gap));
    var light = vec4f(0);
    for (var j=0; j<taps; j++) {
      let t = (f32(j)+.5)/f32(taps); let turn = f32(j)*2.39996+f32(i)*1.94;
      let r = sqrt(fract(f32(j)*.61803+f32(i)*.38197+.5))*mix(a.radius,b.radius,t)*vec2f(1,aspect);
      light += textureSampleLevel(negative,smp,mix(a.uv,b.uv,t)+vec2f(cos(turn),sin(turn))*r,lod);
    }
    let open = visibleAlong(p.xyz,q.xyz,vec3f(0,0,f.lens.x),f.lens.w,.6/size.x,&f,-1,true);
    total += light/f32(taps)*.5*(a.gain+b.gain)*open*f.light.y;
  }
  deposit(id.y*dim.x+id.x,total,batch.frames[0].pose.light.w);
}`

// Kinetics and chemistry, then a spectral view of the dyes on the paper base.
const developCode = /* wgsl */`
@group(0) @binding(0) var<storage,read> latentRG: array<vec2f>;
@group(0) @binding(1) var<storage,read> latentB: array<f32>;
@group(0) @binding(2) var<storage,read> curves: array<vec4f>;
@group(0) @binding(3) var<storage,read> bands: array<vec4f>;
@group(0) @binding(4) var dest: texture_storage_2d<rgba16float,write>;
@group(0) @binding(5) var<uniform> k: array<vec4f,3>; // width height progress colour | grade reversal seed range0 | range1 size viewgain step
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453); }
fn cloud(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),u.x),mix(hash(i+vec2f(0,1)),hash(i+vec2f(1,1)),u.x),u.y);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dest);
  if (any(id.xy >= size)) { return; }
  let full = vec2u(k[0].xy); let step = u32(k[2].w);
  var dose = vec3f(0); var n = 0.0;
  for (var y=0u; y<step; y++) { for (var x=0u; x<step; x++) {
    let q = min(id.xy*step+vec2u(x,y),full-1u); let at = q.y*full.x+q.x;
    dose += vec3f(latentRG[at],latentB[at]); n += 1.0;
  }}
  dose /= n;
  let uv = (vec2f(id.xy)+.5)/vec2f(size)*vec2f(1.0,k[0].y/k[0].x);
  // Fresh developer reaches some areas first. The difference vanishes as
  // development completes, and stays in the print if you stop early.
  let s = k[1].z;
  let stir = (cloud(uv*3.1+s)+.5*cloud(uv*7.3-s)+.25*cloud(uv*17.0+s*2.0))/1.75-.5;
  let time = k[0].z;
  let colour = k[0].w > .5;
  let h = dose/6.0; // relative to the reference grey exposure
  if (!colour) {
    let contrast = 1.7+.6*k[1].x;
    // 4.34 places a grey card at 18.4% reflectance on every grade.
    let x = 4.34*pow(max(h.x,1e-6),contrast);
    let full_density = -log(.008+.94/(1.0+x))/2.302585;
    let start = .045+.2/(1.0+1.6*h.x)-stir*.05;
    let t = saturate((time-start)/(1.0-start));
    let d = (full_density-.0232)*(1.0-exp(-3.7*t))/(1.0-exp(-3.7))+.0232;
    let r = pow(10.0,-d);
    // Warm fibre base, slightly cool silver blacks.
    let tint = mix(vec3f(.975,.995,1.03),vec3f(1.0,.985,.945),smoothstep(.02,.75,r));
    textureStore(dest,id.xy,vec4f(r*tint,r)); return;
  }
  let range = vec2f(k[1].w,k[2].x); let last = k[2].y-1.0;
  var density: vec3f;
  for (var c=0u; c<3u; c++) {
    let p = clamp((log2(max(h[c],1e-7))*.30103-range.x)/(range.y-range.x)*last,0.0,last-.001); let i = u32(p);
    let d = mix(curves[i][c],curves[i+1u][c],fract(p));
    // Developer soaks down through the cyan, magenta, then yellow layers.
    // Reversal paper builds its dye where no light fell.
    let start = .04+.17/(1.0+1.4*select(h[c],d,k[1].y>.5))+f32(c)*.022-stir*.05;
    let t = saturate((time-start)/(1.0-start));
    density[c] = d*(1.0-exp(-3.7*t))/(1.0-exp(-3.7));
  }
  var rgb = vec3f(0); var safe = 0.0;
  for (var i=0u; i<${count}u; i++) {
    let a = bands[i*2u]; let w = bands[i*2u+1u];
    let r = exp(-dot(a.rgb,density)-a.w);
    rgb += w.rgb*r; safe += w.a*r;
  }
  rgb *= k[2].z;
  // Bring colours outside the display gamut toward their own grey.
  let y = dot(rgb,vec3f(.2126729,.7151522,.072175));
  let low = min(rgb.r,min(rgb.g,rgb.b)); let high = max(rgb.r,max(rgb.g,rgb.b));
  var fit = 1.0;
  if (low < 0.0) { fit = min(fit,y/max(1e-6,y-low)); }
  if (high > 1.0) { fit = min(fit,(1.0-y)/max(1e-6,high-y)); }
  rgb = vec3f(y)+(rgb-y)*clamp(fit,0.0,1.0);
  textureStore(dest,id.xy,vec4f(rgb,safe));
}`

const exportCode = /* wgsl */`
@group(0) @binding(0) var print: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0,0,1); }
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let v = clamp(textureLoad(print,vec2i(p.xy),0).rgb,vec3f(0),vec3f(1));
  let e = select(12.92*v,1.055*pow(v,vec3f(1.0/2.4))-.055,v > vec3f(.0031308));
  // Half a code value of noise keeps skies free of steps in an 8-bit file.
  let n = fract(52.9829189*fract(dot(p.xy,vec2f(.06711056,.00583715))))-.5;
  return vec4f(e+n/255.0,1);
}`

// On an upright sheet the width is the short side of the frame.
const enlargerOf = s => enlarger(formats[s.format].width * Math.min(1, s.aspect ?? 1), s.zoom, s.focus, s.aperture)
export const lensHeight = s => enlargerOf(s).height

// Pack a timeline state into the shared Frame layout.
export function packFrame(s, end = s, seconds = 0) {
  const f = new Float32Array(frameFloats)
  const e = enlargerOf(s)
  const a = s.bend, b = end.bend
  f.set([s.x, s.y, s.angle, a[8], ...a.slice(0, 4), e.height, s.zoom, e.focalPlane, e.aperture, e.gain, seconds, 0, Number(!!s.color),
    end.x, end.y, end.angle, b[8], b[9], b[10], Number(!isFlat(a) || !isFlat(b)), 0, ...a.slice(4, 8), ...b.slice(0, 8)])
  s.tools?.forEach((t, i) => {
    if (!t) return
    const u = end.tools?.[i] ?? t, o = poseFloats + i * 16, shape = shapes[i] ?? shapes[0]
    const lit = inBeam(t, shape, e, s.zoom, s.aspect ?? 1.5) || (u !== t && inBeam(u, shape, e, s.zoom, s.aspect ?? 1.5))
    f.set([t.x, t.y, t.z, t.scale, Math.cos(t.angle), Math.sin(t.angle), shape.thick / 250, shape.kind,
      u.x, u.y, u.z, u.scale, Math.cos(u.angle), Math.sin(u.angle), Number(lit), shape.reach], o)
  })
  return f
}
export async function createEngine() {
  const device = await openDevice()
  const kit = createKit(device)
  const negative = createNegative(kit)
  let width = 0, height = 0, latentRG, latentB, print, proof, shade, printCurves, printBands, seed = 1
  let jobs = [], joiner = null
  let queue = [], moving = false, open = null, cell = 1, stockKey = '', format = '', filtration = { pack: [0, 0, 0], filed: false }
  const frames = device.createBuffer({ size: 16 + capacity * frameFloats * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })

  async function setStocks(film, paper) {
    const key = film + '/' + paper
    if (key === stockKey) return
    const stocks = await loadStocks(film, paper)
    stockKey = key
    negative.setStocks(stocks)
    printCurves?.destroy(); printBands?.destroy()
    printCurves = kit.buffer(stocks.paper.curves)
    const p = stocks.paper, bands = new Float32Array(count * 8)
    const lamp = wavelengths.map(w => Math.exp(-.5 * ((w - 617) / 13) ** 2)), total = lamp.reduce((a, b) => a + b)
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < 3; c++) {
        bands[i * 8 + c] = p.dyes[i][c] * Math.LN10
        bands[i * 8 + 4 + c] = p.known[i] ? printWeights[c][i] : 0
      }
      bands[i * 8 + 3] = p.base[i] * Math.LN10
      bands[i * 8 + 7] = p.known[i] ? lamp[i] / total : 0
    }
    printBands = kit.buffer(bands)
  }

  function allocate() {
    for (const r of [latentRG, latentB, print, proof, shade]) r?.destroy()
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    latentRG = device.createBuffer({ size: width * height * 8, usage })
    latentB = device.createBuffer({ size: width * height * 4, usage })
    shade = device.createBuffer({ size: (width + 1) * (height + 1) * 4, usage })
    print = kit.texture(width, height, { label: 'Finished print', mips: mipCount(width, height), usage: GPUTextureUsage.COPY_SRC })
    proof = kit.texture(Math.ceil(width / 3), Math.ceil(height / 3), { label: 'Print in the tray' })
  }

  // With `keep` the sheet and the light it has already seen stay.
  async function load(source, size, options, keep = false) {
    if (keep) { await settled(); size = { width, height } }
    await setStocks(options.film, options.paper)
    await negative.load(source, size.width, size.height, options.tone)
    if (width !== size.width || height !== size.height) { width = size.width; height = size.height; allocate() }
    format = options.format
    await negative.develop(format)
    if (!keep) clear()
  }
  // Finish the exposure through the old negative before it changes, in small
  // pieces as always.
  async function settled() {
    commit()
    while (jobs.length) { work(40); await device.queue.onSubmittedWorkDone() }
  }
  async function restock(options) {
    await settled()
    await setStocks(options.film, options.paper)
    format = options.format
    await negative.develop(format)
  }
  // offset: CC units added to the neutral pack, [cyan, magenta, yellow].
  function filter(offset = [0, 0, 0], filed = false) {
    const pack = negative.stocks.pack.map((v, i) => v + offset[i])
    // A head cannot remove filtration it does not have. Add it to the others.
    const low = Math.min(0, ...pack)
    // Changing a filter also changes the light. Hold print density by
    // weighing the three layers as the eye does.
    const { film, paper } = negative.stocks, card = film.couple([0, 0, 0])
    const light = p => paperExposure(film, paper, card, headTransmission(p))
    const next = pack.map(v => v - low), now = light(next), then = light(negative.stocks.pack)
    const level = Math.exp([.25, .65, .1].reduce((t, w, i) => t - w * Math.log(now[i] / then[i]), 0))
    filtration = { pack: next, filed, level }
    commit(); work()
    negative.project(filtration)
    return filtration.pack
  }

  function clear() {
    jobs = []; joiner = null; queue = []; moving = false; open = null; seed = Math.random() * 40
    if (!latentRG) return
    const encoder = device.createCommandEncoder()
    encoder.clearBuffer(latentRG); encoder.clearBuffer(latentB); encoder.clearBuffer(shade)
    device.queue.submit([encoder.finish()])
  }
  // The integral is cut into short slices which run between frames, so light
  // and hands stay fluid however much there is to compute. Costs are typical
  // milliseconds for one time step over the whole sheet.
  const cost = { 'Shade': .17, 'Shade finely': 2.7, 'Expose moving paper': 12, 'Expose paper': 12 }
  function job(label, code, resources, w, h, list, after) {
    const data = new Float32Array(4 + list.length * frameFloats)
    new Uint32Array(data.buffer, 0, 4).set([list.length, cell, 0, 0])
    list.forEach((f, i) => data.set(f, 4 + i * frameFloats))
    const rows = Math.ceil(h / 8)
    jobs.push({ label, code, resources, w, rows, data, after, row: 0, each: cost[label] * list.length / rows })
  }
  // Run up to about `ms` of the backlog, in order.
  function work(ms = Infinity) {
    while (jobs.length && ms > 0) {
      const j = jobs[0], n = Math.min(j.rows - j.row, Math.max(1, Math.floor(ms / j.each)))
      new Uint32Array(j.data.buffer, 8, 1)[0] = j.row * 8
      device.queue.writeBuffer(frames, 0, j.data)
      const encoder = device.createCommandEncoder()
      kit.compute(encoder, j.label, j.code, j.resources, j.w, n * 8)
      j.row += n; ms -= n * j.each
      if (j.row >= j.rows) { j.after?.(encoder); jobs.shift() }
      device.queue.submit([encoder.finish()])
    }
  }
  // Turn queued time steps into work for the GPU.
  function flush() {
    if (!queue.length) return
    if (moving) job('Expose moving paper', movingCode, [frames, negative.light, kit.linear, latentRG, latentB], width, height, queue)
    else {
      const n = cell > 1 ? 1 : 0
      job(cell > 1 ? 'Shade' : 'Shade finely', shadeCode, [frames, negative.light, shade], Math.ceil(width / cell) + n, Math.ceil(height / cell) + n, queue)
      open = queue[0]
    }
    queue = []; moving = false
  }
  // Multiply the collected light time by the image and add it to the sheet.
  function commit() {
    joiner?.flush().forEach(s => integrate(...s))
    flush()
    if (!open) return
    job('Expose paper', settleCode, [frames, negative.light, kit.linear, latentRG, latentB, shade], width, height, [open], encoder => encoder.clearBuffer(shade))
    open = null
  }
  // Take one interval of the timeline.
  function expose(a, b, seconds) {
    if (!(seconds > 0)) return
    joiner ??= new Joiner(.3 / Math.max(width, height))
    joiner.push([a, b, seconds]).forEach(s => integrate(...s))
  }
  function integrate(a, b, seconds) {
    a = { ...a, aspect: width / height }; b = { ...b, aspect: width / height }
    const travel = (Math.hypot(b.x - a.x, b.y - a.y) + Math.abs(b.angle - a.angle) * .7
      + a.bend.reduce((t, v, i) => t + (i < 9 ? Math.abs(b.bend[i] - v) * (i < 8 ? .9 : .3) : 0), 0)) * Math.max(width, height)
    const lens = lensHeight(a)
    let sweep = 0
    a.tools?.forEach((t, i) => {
      const u = b.tools?.[i], reach = shapes[i]?.reach
      if (!t || !u || t === u) return
      // Near the lens a small movement sweeps the shadow far across the sheet.
      const spread = 1 / Math.max(.08, 1 - Math.max(t.z, u.z) / lens)
      sweep = Math.max(sweep, spread * (Math.hypot(u.x - t.x, u.y - t.y) + Math.abs(u.angle - t.angle) * reach * Math.max(t.scale, u.scale)
        + Math.abs(u.z - t.z) * .5 * spread + Math.abs(u.scale - t.scale) * reach))
    })
    const paper = travel > .01
    // Moving paper: sixteen samples span at most 24 pixels. Tools: a straight
    // sweep is exact, so only the curve of the path limits the step.
    const steps = Math.max(1, Math.min(200, Math.ceil(Math.max(travel / 24, sweep / .012))))
    for (let j = 0; j < steps; j++) {
      const from = between(a, b, j / steps), to = j + 1 === steps ? b : between(a, b, (j + 1) / steps)
      const f = packFrame(from, to, seconds / steps)
      const lit = [...Array(8).keys()].filter(i => f[poseFloats + i * 16 + 7] && f[poseFloats + i * 16 + 14])
      if (paper) {
        if (!moving) { commit(); moving = true }
        queue.push(f)
      } else {
        // Shadows from tools well above the sheet are far softer than 4 pixels.
        const soft = lit.every(i => f[poseFloats + i * 16 + 2] / f[8] * f[11] * width > 9 && f[poseFloats + i * 16 + 10] / f[8] * f[11] * width > 9)
          && !f[22]
        const size = soft ? coarse : 1
        if (moving || size !== cell || (open ?? queue[0]) && !same(open ?? queue[0], f)) { moving ? flush() : commit(); cell = size }
        const prev = queue.at(-1)
        // Nothing moves in the light: lengthen the previous step.
        if (prev && !moves(prev, lit) && !moves(f, lit) && prev.subarray(poseFloats).every((v, i) => v === f[poseFloats + i] || !lit.includes(i >> 4) && !prev[poseFloats + (i & ~15) + 14])) { prev[13] += f[13]; continue }
        queue.push(f)
      }
      if (queue.length === capacity) flush()
    }
  }
  const same = (a, b) => a.subarray(0, 28).every((v, i) => v === b[i] || i === 13 || i === 14)
  const moves = (f, lit) => lit.some(i => { const o = poseFloats + i * 16; for (let k = 0; k < 4; k++) if (f[o + k] !== f[o + 8 + k]) return true; return f[o + 4] !== f[o + 12] })

  function develop(state, full) {
    if (full) { commit(); work() }
    const dest = full ? print : proof
    const p = negative.stocks.paper
    const u = kit.uniform([width, height, state.progress, Number(!!state.color), state.grade, Number(p.reversal), seed, p.range[0], p.range[1], p.size, p.gain, full ? 1 : 3])
    const encoder = device.createCommandEncoder()
    kit.compute(encoder, 'Develop print', developCode, [latentRG, latentB, printCurves, printBands, full ? kit.level(print, 0) : proof, u], dest.width, dest.height)
    if (full) kit.buildMips(encoder, print)
    device.queue.submit([encoder.finish()])
    device.queue.onSubmittedWorkDone().then(() => u.destroy())
  }

  let exporter
  async function exportPNG() {
    const module = exporter ??= device.createShaderModule({ code: exportCode })
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('webgpu')
    context.configure({ device, format: 'rgba8unorm', alphaMode: 'opaque' })
    const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] } })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: print.createView() }] }))
    pass.draw(3); pass.end()
    device.queue.submit([encoder.finish()])
    try { return await canvas.convertToBlob({ type: 'image/png' }) } finally { context.unconfigure() }
  }
  const ready = kit.warm([['Shade', shadeCode], ['Expose paper', settleCode], ['Expose moving paper', movingCode], ['Develop print', developCode]])
  return { ready, device, kit, load, restock, filter, clear, expose, commit, work, develop, exportPNG, negative,
    // Milliseconds of typical GPU time still to go.
    get left() { return jobs.reduce((t, j) => t + (j.rows - j.row) * j.each, 0) + queue.length * 12 + (open ? 12 : 0) },
    get idle() { return !jobs.length && !queue.length && !open && !joiner?.list.length },
    get print() { return print }, get proof() { return proof }, get width() { return width }, get height() { return height },
    get aspect() { return width / height }, get pack() { return filtration.pack }, get latent() { return [latentRG, latentB] } }
}
