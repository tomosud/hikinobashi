// Photograph → restored scene light → exposed emulsion → developed negative.
// All spatial emulsion effects use the physical size of the film frame.
import { chromaSize, easelWeights, fringe, grains, headTransmission, lamp, lensColour, paperExposure, silverGrain } from './film.js'
import { bands as bands3, greyPaper, splitCode, splitSize } from './gels.js'
import { cloudMix, cloudSigma } from './grain.js'
import { count, wavelengths } from './spectra.js'
import { createEnlarger } from './enlarge.js'
import { halfFloats, mipCount } from './gpu.js'

// Long side of the exposed frame in millimetres.
export const formats = {
  '135': { label: '35 mm', width: 36 },
  '120': { label: '6 × 9', width: 84 },
  '4x5': { label: '4 × 5 in', width: 120 },
}

const io = (inputs, uniforms = true) => inputs.map((t, i) => `@group(0) @binding(${i}) var ${t};`).join('\n')
  + (uniforms ? `\n@group(0) @binding(${inputs.length}) var<uniform> k: array<vec4f,4>;\n` : '\n')
const out = 'dest: texture_storage_2d<rgba16float,write>'
const main = body => `
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dest);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let uv = (vec2f(id.xy)+.5)/vec2f(size);
${body}
}`

// ---- Tone restoration -------------------------------------------------------
// A finished photograph has a camera curve and clipped highlights baked in.
// Film would print that contrast twice, so recover scene light first.
const decode = `
fn decode(v: vec3f) -> vec3f { return select(v/12.92, pow((v+.055)/1.055,vec3f(2.4)), v>vec3f(.04045)); }
// Inverse of y = 1.06 xⁿ/(xⁿ+sⁿ), anchored at middle grey. Display white
// returns 4.7 (26 × grey) with a finite slope.
// k[0].x is the strength of the curve in this photograph, from 0 for plain
// linear light to 1 for the full curve. See tone.js.
fn uncurve(y: vec3f) -> vec3f {
  let full = .18*pow((y/(1.06-y))/(.18/.88), vec3f(1.0/1.35));
  return pow(max(y,vec3f(1e-7)),vec3f(1.0-k[0].x))*pow(max(full,vec3f(1e-7)),vec3f(k[0].x));
}
fn clipped(v: vec3f) -> vec3f { return smoothstep(vec3f(.955),vec3f(.996),v); }
`
const surveyCode = io(['source: texture_2d<f32>', out, 'marks: texture_storage_2d<rgba16float,write>']) + decode + main(`
  // Colour of bright but unclipped surroundings, and the extent of clipping.
  let full = vec2i(textureDimensions(source));
  let step = vec2f(full)/vec2f(size);
  var tint = vec4f(0); var mark = vec4f(0);
  for (var j=0; j<4; j++) { for (var i=0; i<4; i++) {
    let v = textureLoad(source,clamp(vec2i((vec2f(p)+(vec2f(f32(i),f32(j))+.5)*.25)*step),vec2i(0),full-1),0).rgb;
    let c = clipped(v); let top = max(v.r,max(v.g,v.b));
    let w = (1.0-max(c.r,max(c.g,c.b)))*smoothstep(.35,.85,top);
    let x = uncurve(decode(v));
    tint += vec4f(x/max(1e-4,max(x.r,max(x.g,x.b))),1.0)*w;
    mark += vec4f(c,min(c.r,min(c.g,c.b)));
  }}
  textureStore(dest,p,tint/16.0+vec4f(1e-5));
  textureStore(marks,p,mark/16.0);`)
const restoreCode = io(['source: texture_2d<f32>', out, 'tints: texture_2d<f32>', 'marks: texture_2d<f32>', 'smp: sampler']) + decode + `
fn at(p: vec2i) -> vec3f { return textureLoad(source,clamp(p,vec2i(0),vec2i(textureDimensions(source))-1),0).rgb; }
` + main(`
  let centre = at(p);
  // 8-bit steps become visible once highlights are stretched. Estimate the
  // value inside each step from similar neighbours, never leaving the step.
  var total = centre; var weight = vec3f(1);
  for (var ring=1; ring<=3; ring++) { for (var n=0; n<8; n++) {
    let a = f32(n)*.785398+f32(ring)*.3927; let r = f32(ring)*1.9;
    let q = at(p+vec2i(round(vec2f(cos(a),sin(a))*r)));
    let w = max(vec3f(0),1.0-abs(q-centre)*255.0/2.6);
    total += q*w; weight += w;
  }}
  let value = clamp(total/weight, max(vec3f(0),centre-.55/255.0), centre+.55/255.0);
  let c = clipped(centre);
  var x = uncurve(decode(clamp(value,vec3f(0),vec3f(1))));
  let top = max(c.r,max(c.g,c.b));
  if (top > 0.0) {
    var tint = vec4f(0);
    for (var l=1.0; l<8.0; l+=1.0) { let s = textureSampleLevel(tints,smp,uv,l); tint += s*exp2(-l*.6)/max(.002,s.a); if (tint.a > 1.2) { break; } }
    let ratio = tint.rgb/max(1e-4,tint.a);
    // A channel which survived sets the level of those which clipped.
    let open = 1.0-c;
    let level = dot(x/max(ratio,vec3f(.05)),open)/max(1e-3,dot(open,vec3f(1)));
    let rebuilt = clamp(ratio*level, x, x*4.0);
    x = mix(x,rebuilt,c*smoothstep(.05,.6,dot(open,vec3f(1))));
    // Fully clipped areas have no detail left. Give them a smooth interior
    // rising with their extent, so burning in finds a gradual tone. By how
    // much was set with real HDR photographs.
    var depth = 0.0;
    for (var l=1.0; l<7.0; l+=1.0) { depth += textureSampleLevel(marks,smp,uv,l).a/6.0; }
    x *= exp2(2.0*depth*min(c.r,min(c.g,c.b)));
  }
  textureStore(dest,p,vec4f(min(x,vec3f(60000)),1));`)

// ---- Resampling -------------------------------------------------------------
const resampleCode = io(['source: texture_2d<f32>', out], false) + `
fn at(p: vec2i) -> vec3f { return max(vec3f(0),textureLoad(source,clamp(p,vec2i(0),vec2i(textureDimensions(source))-1),0).rgb); }
// Interpolate near-perceptual values: ringing stays invisible in shadows.
fn pack(v: vec3f) -> vec3f { return pow(v,vec3f(1.0/2.4)); }
fn lanczos(x: f32, a: f32) -> f32 {
  if (abs(x) < 1e-4) { return 1.0; } if (abs(x) >= a) { return 0.0; }
  let t = 3.14159265*x; return a*sin(t)*sin(t/a)/(t*t);
}
` + main(`
  let source_size = vec2f(textureDimensions(source));
  let scale = source_size/vec2f(size);
  let pos = uv*source_size-.5;
  if (max(scale.x,scale.y) > 1.02) {
    // Reduce scene light, not encoded values.
    let reach = vec2i(ceil(scale*2.0)); let origin = vec2i(floor(pos));
    var total = vec3f(0); var weight = 0.0;
    for (var j=-reach.y; j<=reach.y+1; j++) { for (var i=-reach.x; i<=reach.x+1; i++) {
      let q = origin+vec2i(i,j); let d = (vec2f(q)-pos)/scale;
      let w = lanczos(d.x,2.0)*lanczos(d.y,2.0);
      total += at(q)*w; weight += w;
    }}
    textureStore(dest,p,vec4f(min(max(total/weight,vec3f(0)),vec3f(60000)),1)); return;
  }
  let origin = vec2i(floor(pos)); let f = fract(pos);
  var total = vec3f(0); var weight = 0.0; var low = vec3f(1e6); var high = vec3f(-1e6);
  for (var j=-2; j<=3; j++) { for (var i=-2; i<=3; i++) {
    let v = pack(at(origin+vec2i(i,j)));
    let w = lanczos(f32(i)-f.x,3.0)*lanczos(f32(j)-f.y,3.0);
    total += v*w; weight += w;
    if (i>=0&&i<=1&&j>=0&&j<=1) { low = min(low,v); high = max(high,v); }
  }}
  let v = total/weight;
  let slack = (high-low)*.12;
  textureStore(dest,p,vec4f(min(pow(max(vec3f(0),clamp(v,low-slack,high+slack)),vec3f(2.4)),vec3f(60000)),1));`)

// ---- Emulsion ---------------------------------------------------------------
const exposeCode = io(['scene: texture_2d<f32>', out, 'chroma: texture_2d_array<f32>', 'smp: sampler'], false) + main(`
  let rgb = max(textureLoad(scene,p,0).rgb,vec3f(0));
  let top = max(rgb.r,max(rgb.g,rgb.b));
  if (top < 1e-7) { textureStore(dest,p,vec4f(0)); return; }
  let v = rgb/top;
  var face = 0; var q = v.gb;
  if (v.g >= v.r && v.g >= v.b) { face = 1; q = v.br; } else if (v.b >= v.r) { face = 2; q = v.rg; }
  let t = (sqrt(q)*${chromaSize - 1}.0+.5)/${chromaSize}.0;
  textureStore(dest,p,min(vec4f(60000),top*textureSampleLevel(chroma,smp,t,face,0.0)));`)
// Light scattered in the emulsion, then reflected from the film base.
const scatterCode = io(['raw: texture_2d<f32>', out, 'near1: texture_2d<f32>', 'near2: texture_2d<f32>',
  'back1: texture_2d<f32>', 'back2: texture_2d<f32>', 'back3: texture_2d<f32>', 'smp: sampler']) + main(`
  // The core of the scattered light, 2.1 µm wide, is finer than a pixel.
  let s = k[2].x; var sharp = vec4f(0); let last = vec2i(size)-1;
  for (var j=-1; j<=1; j++) { for (var i=-1; i<=1; i++) {
    let w = select(s,1.0-2.0*s,i == 0)*select(s,1.0-2.0*s,j == 0);
    sharp += w*textureLoad(raw,clamp(p+vec2i(i,j),vec2i(0),last),0);
  }}
  let tail = .62*textureSampleLevel(near1,smp,uv,0.0)+.38*textureSampleLevel(near2,smp,uv,0.0);
  let scattered = mix(sharp,tail,k[0]);
  let halo = .5714*textureSampleLevel(back1,smp,uv,0.0)+.2857*textureSampleLevel(back2,smp,uv,0.0)+.1429*textureSampleLevel(back3,smp,uv,0.0);
  textureStore(dest,p,(scattered+k[1]*halo)/(1.0+k[1]));`)
const curveRead = `
fn curve(logH: vec3f, column: u32) -> vec3f {
  let n = k[0].z; var d: vec3f;
  for (var c=0u; c<3u; c++) {
    let t = clamp((logH[c]-k[0].x)/(k[0].y-k[0].x)*(n-1.0),0.0,n-1.001); let i = u32(t);
    d[c] = mix(curves[i*3u+column][c],curves[(i+1u)*3u+column][c],fract(t));
  }
  return d;
}
fn log10(v: vec4f) -> vec4f { return log2(max(v,vec4f(1e-6)))*.30103; }
`
const inhibitCode = io(['raw: texture_2d<f32>', out, 'curves: array<vec4f>']).replace('var curves', 'var<storage,read> curves').replace('vec4f,4>', 'vec4f,5>') + curveRead + main(`
  let d = curve(log10(textureLoad(raw,p,0)).rgb,0u);
  let m = mat3x3f(k[2].xyz,k[3].xyz,k[4].xyz);
  textureStore(dest,p,vec4f(m*d,0));`)
const developCode = io(['raw: texture_2d<f32>', out, 'curves: array<vec4f>', 'near: texture_2d<f32>',
  'far1: texture_2d<f32>', 'far2: texture_2d<f32>', 'smp: sampler']).replace('var curves', 'var<storage,read> curves') + curveRead + `
fn noise(q: vec2i, layer: u32) -> vec4f {
  var v = vec4u(vec2u(q+vec2i(4096)),layer,0x9e3779b9u)*1664525u+1013904223u;
  v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z; v ^= v>>vec4u(16u);
  v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z;
  let u = (vec4f(v>>vec4u(8u))+.5)/16777216.0;
  let r = sqrt(-2.0*log(u.xz)); let a = 6.2831853*u.yw;
  return vec4f(r.x*cos(a.x),r.x*sin(a.x),r.y*cos(a.y),r.y*sin(a.y));
}
` + main(`
  let raw4 = log10(textureLoad(raw,p,0));
  let held = .94*textureSampleLevel(near,smp,uv,0.0).rgb+.0372*textureSampleLevel(far1,smp,uv,0.0).rgb+.0228*textureSampleLevel(far2,smp,uv,0.0).rgb;
  let logH = raw4.rgb-held;
  // Dye clouds: a random number in each layer and pixel, soft over its
  // neighbours. See film.js for how much, and grain.js for what lies between.
  // They come in two sizes, see grain.js.
  let b = max(vec2f(.3),k[1].z*vec2f(${cloudMix[0][0]},${cloudMix[1][0]})); var g = vec4f(0); var other = vec4f(0); var energy = vec2f(0);
  let wide = clamp(i32(ceil(3.4*b.y)),1,9);
  for (var j=-wide; j<=wide; j++) { for (var i=-wide; i<=wide; i++) {
    let w = exp(-.5*f32(i*i+j*j)/(b*b)); if (w.y < .003) { continue; }
    if (w.x > .004) { g += w.x*noise(p+vec2i(i,j),u32(k[1].w)); energy.x += w.x; }
    other += w.y*noise(p+vec2i(i,j),u32(k[1].w)+4096u); energy.y += w.y;
  }}
  g = ${cloudMix[0][1]}*g/energy.x+${cloudMix[1][1]}*other/energy.y;
  let dye = curve(logH,1u); let deviation = curve(raw4.rgb,2u)*k[1].x;
  // Few clouds in a pixel are spread like a count: never below none, and with
  // a longer tail above.
  let lean = min(vec3f(1.5),deviation/max(dye,vec3f(1e-4)))*max(vec3f(0),1.0-dye/k[2].xyz);
  let colour = max(vec3f(0),dye+deviation*(g.rgb+lean*(g.rgb*g.rgb-1.0)/6.0));
  // Traditional silver emulsion: gamma .62, long shoulder, coarser grain.
  let h = raw4.a;
  let silver = 2.35/(1.0+exp(-1.12*(h-.62)));
  let mono = silver+k[1].y*sqrt(silver)*g.a;
  textureStore(dest,p,vec4f(colour,max(0.0,mono)));`)

// Spectral projection through the dyes. Every pixel integrates all 81 bands.
// The view is drawn at once; the light on the paper follows in slices of rows.
const projectCode = view => (io(['density: texture_2d<f32>', out, 'bands: array<vec4f>', 'smp: sampler']).replace('var bands', 'var<storage,read> bands') + `
fn hash(p: f32) -> f32 { return fract(52.982*fract(p*.06711056+.2917)); }
fn wave(t: f32) -> f32 { let i=floor(t); let f=fract(t); return mix(hash(i),hash(i+1.0),f*f*(3.0-2.0*f))-.5; }
` + main(`
  let d = ${view ? 'textureSampleLevel(density,smp,uv,0.0)' : 'textureLoad(density,p,0)'};
  // Negative carrier. Its opening is baked into the image plane, so focus,
  // aperture and paper tilt soften the edge exactly as they do the picture.
  let shape = vec2f(1.0,k[0].x);
  let q = abs(uv-.5)*shape-shape*.5;
  let along = select(uv.x*1.0+select(3.0,5.0,uv.y>.5),uv.y*shape.y+select(0.0,9.0,uv.x>.5),q.x>q.y);
  let rough = k[0].z;
  let ragged = wave(along*9.0)*.55+wave(along*47.0)*.28+wave(along*260.0)*.17;
  let corner = k[0].y*1.5;
  let inner = q+vec2f(k[0].y+corner);
  let edge = length(max(inner,vec2f(0)))+min(0.0,max(inner.x,inner.y))-corner+ragged*rough;
  // Red and blue light draw the picture a trace smaller and larger than green.
  let far = select(abs(uv.x-.5),abs(uv.y-.5)*shape.y,q.y > q.x)*${fringe};
  let open = smoothstep(vec3f(.00042),vec3f(-.00042),edge+vec3f(0,-far,far));
  // Glancing light from the metal rim makes a thin, uneven brighter line.
  let rim = exp(-pow((edge+.0011)/.0008,2.0))*(.34+.5*wave(along*31.0));
  // A filed carrier also passes the rebate outside the frame: clear on a
  // negative, black on a slide.
  let film_edge = max(q.x,q.y)+k[0].w;
  let rebate = select(0.0,smoothstep(-.0004,.0004,film_edge),k[0].w > 0.0);
  let dye = mix(d.rgb,k[2].rgb,rebate); let shift = (uv-.5)*${fringe};
  let blue = mix(textureSampleLevel(density,smp,uv-shift,0.0).rgb,k[2].rgb,rebate);
  let red = mix(textureSampleLevel(density,smp,uv+shift,0.0).rgb,k[2].rgb,rebate);
  var total = vec3f(0); var level = 0.0;
  for (var i=0u; i<${count}u; i++) {
    let a = bands[i*2u]; let w = bands[i*2u+1u];
    let s = abs(w.w); let blueish = w.w > 0.0;
    let t = exp(-dot(a.rgb,mix(dye,select(red,blue,blueish),s))-a.w);
    total += w.rgb*t*mix(open.x,select(open.z,open.y,blueish),s);
  }
  let mono = exp(-2.302585*mix(d.a,0.0,rebate));
  ${view ? 'textureStore(dest,p,vec4f(total*k[1].x,mono*open.x)*(1.0+rim));'
         : 'textureStore(dest,p,min(vec4f(60000),vec4f(total*k[1].x,mono*k[1].y*open.x)*(1.0+rim)));'}`))
  .replace('id: vec3u) {', 'at: vec3u) {\n  let id = at+vec3u(0,u32(k[1].z),0);')
// Mean silver density of an 18.4% grey card in the emulsion above.
const code = { eye: projectCode(true), paper: projectCode(false) }
const greySilver = 2.35 / (1 + Math.exp(1.12 * .62))

// All of it, to be compiled ahead.
export const steps = [['Resample', resampleCode], ['Expose film', exposeCode], ['Scatter and halation', scatterCode], ['Release inhibitors', inhibitCode], ['Develop film', developCode],
  ['Project for the eye', code.eye], ['Project onto paper', code.paper], ['Divide the light', splitCode]]

export function createNegative(kit) {
  const { device, compute, texture, buffer, uniform, level, buildMips, blur, take, give, linear } = kit
  const enlarger = createEnlarger(kit)
  let cleaned // the last photograph after cleaning, to spare the work when only its tones change
  let stocks, curves, chroma, density, geometry, micron = 1
  let coarse = grains.own // how much larger the grain is than the film's own
  let serial = 7 // another piece of film has other grain
  const kept = {}
  const split = device.createTexture({ label: 'Light in three bands', size: [splitSize, splitSize, splitSize * 3], dimension: '3d', format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING })
  const span = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })

  function release(name) { kept[name]?.destroy(); kept[name] = null }
  async function finish(encoder, trash) {
    device.queue.submit([encoder.finish()])
    await device.queue.onSubmittedWorkDone()
    trash.forEach(t => t.destroy())
  }

  function setStocks(next) {
    stocks = next
    curves?.destroy(); chroma?.destroy()
    curves = buffer(next.film.curves)
    chroma = device.createTexture({ label: 'Film response by chromaticity', size: [chromaSize, chromaSize, 3], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
    device.queue.writeTexture({ texture: chroma }, halfFloats(next.film.chroma), { bytesPerRow: chromaSize * 8, rowsPerImage: chromaSize }, [chromaSize, chromaSize, 3])
  }

  // Restored, scene-linear photograph at the working size.
  // clean: { strength, detail, key, ...pace } removes noise or adds detail first.
  async function load(source, width, height, tone = 1, clean = null) {
    const trash = []
    let sizeIn = [source.width, source.height]
    let input = source.texture ?? device.createTexture({ label: 'Photograph', size: sizeIn, format: source.linear ? 'rgba32float' : 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
    trash.push(input)
    if (source.texture) { /* already on the GPU */ }
    else if (source.linear) device.queue.writeTexture({ texture: input }, source.linear, { bytesPerRow: source.width * 16 }, sizeIn)
    else device.queue.copyExternalImageToTexture({ source }, { texture: input }, sizeIn)
    if (clean && !source.linear && !source.texture) {
      const same = ['key', 'strength', 'detail'].every(k => cleaned?.[k] === clean[k])
      if (!same) {
        cleaned?.texture?.destroy(); cleaned = null
        const k = Math.max(width, height) / Math.max(...sizeIn)
        try {
          cleaned = { key: clean.key, strength: clean.strength, detail: clean.detail, texture: await enlarger.enlarge(input, ...sizeIn.map(v => Math.max(8, Math.round(v * k))), clean) }
        } catch (error) { trash.forEach(t => t.destroy()); throw error }
      }
      if (cleaned.texture) { input = cleaned.texture; sizeIn = [input.width, input.height] }
    } else { cleaned?.texture?.destroy(); cleaned = null }
    let encoder = device.createCommandEncoder()
    let linearSource = input
    if (!source.linear) {
      const reduce = Math.max(1, Math.ceil(Math.max(...sizeIn) / 1024))
      const w = Math.max(1, Math.round(sizeIn[0] / reduce)), h = Math.max(1, Math.round(sizeIn[1] / reduce))
      const tints = texture(w, h, { mips: mipCount(w, h) }), marks = texture(w, h, { mips: mipCount(w, h) })
      linearSource = texture(...sizeIn)
      const strength = uniform([tone, ...Array(15).fill(0)])
      trash.push(tints, marks, linearSource, strength)
      compute(encoder, 'Survey highlights', surveyCode, [input, level(tints, 0), level(marks, 0), strength], w, h)
      buildMips(encoder, tints); buildMips(encoder, marks)
      compute(encoder, 'Restore tones', restoreCode, [input, linearSource, tints, marks, linear, strength], ...sizeIn)
    }
    release('scene')
    kept.scene = texture(width, height, { label: 'Scene light', usage: GPUTextureUsage.COPY_SRC })
    compute(encoder, 'Resample', resampleCode, [linearSource, kept.scene], width, height)
    await finish(encoder, trash)
    geometry = { width, height }; serial = 7 + (serial - 6) % 1000
  }

  // The scene light on this film, to be put back later as it is. pause: waits
  // until there is time for the next piece. Nothing, if the film changes meanwhile.
  async function keep(pause) {
    const { width, height } = geometry, now = kept.scene, row = Math.ceil(width / 32) * 256, rows = 256
    const film = { width, height, row, serial }, pieces = []
    const back = device.createBuffer({ size: row * rows, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    try {
      for (let y = 0; y < height; y += rows) {
        await pause()
        if (kept.scene !== now) return null
        const n = Math.min(rows, height - y), encoder = device.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture: now, origin: [0, y] }, { buffer: back, bytesPerRow: row }, [width, n])
        device.queue.submit([encoder.finish()])
        await back.mapAsync(GPUMapMode.READ)
        pieces.push(new Blob([back.getMappedRange(0, row * n)]))
        back.unmap()
      }
    } finally { back.destroy() }
    return { ...film, data: new Blob(pieces) }
  }
  async function put(film) {
    const data = await film.data.arrayBuffer(), { width, height, row } = film
    release('scene')
    kept.scene = texture(width, height, { label: 'Scene light', usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST })
    device.queue.writeTexture({ texture: kept.scene }, data, { bytesPerRow: row }, [width, height])
    geometry = { width, height }; serial = film.serial
  }

  // Expose and develop the film. Repeats only when the stock or format changes.
  async function develop(format) {
    const { width, height } = geometry
    micron = formats[format].width * 1000 / Math.max(width, height)
    const trash = [], film = stocks.film
    const make = () => take(trash, width, height)
    let encoder = device.createCommandEncoder()
    const raw = make(), exposed = make()
    compute(encoder, 'Expose film', exposeCode, [kept.scene, raw, chroma, linear], width, height)
    const wide = um => blur(encoder, raw, Math.max(.35, um / micron), trash)
    const scatter = uniform([.76, .65, .67, .7, ...film.halation, .02, Math.min(.33, .5 * (2.1 / micron) ** 2), ...Array(7).fill(0)])
    trash.push(scatter)
    const glows = [9.8, 23, 65, 92, 113].map(wide)
    compute(encoder, 'Scatter and halation', scatterCode, [raw, exposed, ...glows, linear, scatter], width, height)
    give(trash, raw, ...glows)
    const inhibitor = make()
    const grain = coarse.strength / micron
    const settings = uniform([film.range[0], film.range[1], film.size, 0, grain, silverGrain * coarse.strength / micron, cloudSigma * coarse.size / micron, serial, ...film.top, 0, 0, 0, 0, 0])
    trash.push(settings)
    const release = uniform([film.range[0], film.range[1], film.size, 0, 0, 0, 0, 0, ...film.couplers.flatMap(r => [...r, 0])])
    trash.push(release)
    compute(encoder, 'Release inhibitors', inhibitCode, [exposed, inhibitor, curves, release], width, height)
    const spread = um => blur(encoder, inhibitor, Math.max(.35, um / micron), trash)
    density = null; kept.density?.destroy()
    kept.density = density = texture(width, height, { label: 'Developed negative' })
    compute(encoder, 'Develop film', developCode, [exposed, density, curves, spread(20), spread(210), spread(500), linear, settings], width, height)
    await finish(encoder, trash)
  }

  // Shine the filtered lamp through the dyes, onto the paper or for the eye.
  const bandsOf = (weights, pack) => {
    const { film } = stocks, head = headTransmission(pack), data = new Float32Array(count * 8)
    for (let i = 0; i < count; i++) {
      const on = film.known[i] ? 1 : 0
      for (let c = 0; c < 3; c++) {
        data[i * 8 + c] = film.dyes[i][c] * Math.LN10
        data[i * 8 + 4 + c] = weights[c][i] * head[i] * on
      }
      data[i * 8 + 3] = film.base[i] * Math.LN10
      data[i * 8 + 7] = lensColour[i]
    }
    return buffer(data)
  }
  const settings = (filed, gain, silver, row) => uniform([geometry.height / geometry.width, .0045, filed ? .0062 : .0011, filed ? .0125 : 0,
    gain, silver, row, 0, ...stocks.film.clear, 0, 0, 0, 0, 0])
  // The textures keep their identity for as long as the sheet keeps its size.
  function ready() {
    const { width, height } = geometry
    if (kept.light?.width === width && kept.light.height === height) return
    for (const name of ['light', 'glow', 'draft']) release(name)
    kept.light = texture(width, height, { label: 'Light on the paper layers', mips: mipCount(width, height), usage: GPUTextureUsage.COPY_SRC })
    kept.glow = texture(width, height, { label: 'Visible projection', mips: mipCount(width, height) })
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2)
    kept.draft = texture(w, h, { label: 'Visible projection while the filters turn', mips: mipCount(w, h) })
  }
  let shown = 'glow'
  function show({ pack, filed = false }, draft = false) {
    ready()
    shown = draft ? 'draft' : 'glow'
    const encoder = device.createCommandEncoder(), dest = kept[shown], bands = bandsOf(easelWeights, pack), k = settings(filed, 1, 1, 0)
    compute(encoder, 'Project for the eye', code.eye, [density, level(dest, 0), bands, linear, k], dest.width, dest.height)
    buildMips(encoder, dest)
    device.queue.submit([encoder.finish()])
    device.queue.onSubmittedWorkDone().then(() => { bands.destroy(); k.destroy() })
  }
  // How the light is divided among red, green and blue, for the filters in its
  // way. See gels.js. It changes with the film, the paper and the colour head.
  function divide(encoder, bands, pack, gain) {
    const { film, paper } = stocks, head = headTransmission(pack), light = d => paperExposure(film, paper, d, head).map(v => Math.log2(v * gain))
    const grey = bands3.map(f => wavelengths.reduce((t, nm, i) => t + lamp[i] * greyPaper[i] * f(nm), 0)), all = grey[0] + grey[1] + grey[2]
    device.queue.writeBuffer(span, 0, new Float32Array([...light(film.top.map(v => v * 1.05)), gain, ...light([-.05, -.05, -.05]), 0, ...film.top, 0, ...grey.map(v => v / all), 0]))
    const p = kit.pipeline(splitCode, 'Divide the light'), pass = encoder.beginComputePass({ label: 'Divide the light' })
    pass.setPipeline(p)
    pass.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ buffer: bands }, split.createView(), { buffer: span }].map((resource, binding) => ({ binding, resource })) }))
    pass.dispatchWorkgroups(splitSize / 4, splitSize / 4, splitSize * 3 / 4)
    pass.end()
  }
  // One slice of the light for the paper. The last one completes it.
  function project(encoder, job, row, rows, last) {
    const { width } = geometry, { pack, filed = false, level: lampLevel = 1 } = job
    job.bands ??= bandsOf(stocks.paper.sensitivity.map(s => s.map((v, i) => v * lamp[i])), pack)
    const k = settings(filed, stocks.gain * lampLevel, 10 ** greySilver, row), done = [k]
    compute(encoder, 'Project onto paper', code.paper, [density, level(kept.light, 0), job.bands, linear, k], width, rows)
    if (last) { buildMips(encoder, kept.light); divide(encoder, job.bands, pack, stocks.gain * lampLevel); done.push(job.bands) }
    return done
  }

  // What the magnifier shows of the grain in the projection. The amount is that
  // of a grey card.
  const look = () => {
    const { film } = stocks, i = Math.round(-film.range[0] / (film.range[1] - film.range[0]) * (film.size - 1))
    return { micron, width: geometry.width * micron, height: geometry.height * micron, seed: serial, grain: coarse,
      noise: [...film.curves.subarray(i * 12 + 8, i * 12 + 11), silverGrain * Math.sqrt(greySilver)].map(v => v * coarse.strength) }
  }
  const coarsen = (key = 'own') => { coarse = grains[key] }
  return { setStocks, coarsen, load, keep, put, develop, project, show, ready, look,
    get width() { return geometry.width }, get height() { return geometry.height }, get draft() { return shown === 'draft' },
    get light() { return kept.light }, get split() { return [split, span] }, get glow() { return kept[shown] }, get scene() { return kept.scene },
    get aspect() { return geometry ? geometry.width / geometry.height : 1.5 }, // width by height
    get density() { return kept.density }, get stocks() { return stocks }, formats }
}
