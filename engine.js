// The exposure itself: light integrated on paper, development and output.
import { headTransmission, loadStocks, paperExposure, printWeights } from './film.js'
import { count, wavelengths } from './spectra.js'
import { between, Joiner } from './timeline.js'
import { createKit, mipCount, openDevice } from './gpu.js'
import { createNegative, formats, steps } from './negative.js'
import { deform, flatSheet, isFlat, peak } from './geometry.js'
import { bathWGSL, trays } from './bath.js'
import { cloudArea, cloudSigma, dyeBands, dyeCube, grainOf, printNoise, silverArea, silverBase, silverSigma, trace } from './grain.js'
import { celSlots, curlsOf, enlarger, feather, frameFloats, inBeam, isCel, opticsWGSL, perCel, poseFloats, shapeCel, shapes, toolFloats, toolSlots } from './optics.js'
import { drawPlants } from './plants.js'
import { around, blankCel, celWGSL, layPicture, splitWGSL, turnable, turnPicture } from './gels.js'

const capacity = 16
const taps = 96
const header = 16 // floats before the frames
const coarse = 4 // shade is stored per 4 × 4 pixels where shadows are soft

const head = opticsWGSL + /* wgsl */`
// count: frames, cell size, first row, tools in the light. rest: whether only
// curls move, the seconds of all frames, and the pixels of the sheet. curls: the most of each in them.
struct Batch { count: vec4u, rest: vec4f, corners: vec4f, edges: vec4f, frames: array<Frame,${capacity}> }
@group(0) @binding(0) var<storage,read> batch: Batch;
@group(0) @binding(8) var plantEdge: texture_2d_array<f32>;
@group(0) @binding(9) var plantSoft: texture_2d_array<f32>;
@group(0) @binding(10) var plantSmp: sampler;
${celWGSL(11)}
var<private> slot = 0u;
fn toolAt(i: i32) -> Tool { return batch.frames[slot].tools[i]; }
fn toolCount() -> i32 { return i32(batch.count.w); }
fn celSheet(id: i32) -> Cel { return batch.frames[slot].cels[id]; }
`
// While paper and optics rest, light and shade separate: sum the seconds each
// spot stays lit, and multiply by the projected image once at the end.
// Behind a filter or the cel, it is the seconds of red, of green and of blue.
const shadeOf = colour => head + /* wgsl */`
@group(0) @binding(2) var<storage,read_write> shade: array<f32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(0,batch.count.z,0);
  let size = batch.rest.zw; let cell = batch.count.y;
  let dim = vec2u(ceil(size/f32(cell)))+select(0u,1u,cell > 1u);
  if (any(id.xy >= dim)) { return; }
  let uv = select((vec2f(id.xy)+.5)/size,vec2f(id.xy)*f32(cell)/size,cell > 1u); let aspect = size.x/size.y;
  var total = ${colour ? 'vec3f(0)' : '0.0'}; var point = vec4f(0);
  for (var i=0u; i<batch.count.x; i++) {
    slot = i; var f = batch.frames[i].pose;
    if (i == 0u) { point = onBoard(uv,aspect,&f); }
    total += f.light.y*visibleAlong(point.xyz,point.xyz,vec3f(0,0,f.lens.x),f.lens.w,.6/size.x,&f,-1,true)${colour ? `
      *colourBetween(point.xyz,point.xyz,vec3f(0,0,f.lens.x),f.lens.w,vec3f(0,0,f.lens.x),f.lens.w,.6/size.x,-1,true)` : ''};
  }
  ${colour ? 'let k = (id.y*dim.x+id.x)*3u; shade[k] += total.x; shade[k+1u] += total.y; shade[k+2u] += total.z;' : 'shade[id.y*dim.x+id.x] += total;'}
}`
const shadeCode = shadeOf(false), shadeColour = shadeOf(true)
const latentBindings = /* wgsl */`
@group(0) @binding(1) var negative: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var<storage,read_write> latentRG: array<vec2f>;
@group(0) @binding(4) var<storage,read_write> latentB: array<f32>;
// Pixels of the negative to one of the sheet.
fn footprint(f: Pose) -> f32 { return f32(textureDimensions(negative).x)/(batch.rest.z*f.lens.y); }
fn deposit(at: u32, light: vec4f, colour: f32) {
  let dose = select(vec3f(light.a,0,0),light.rgb,colour > .5);
  latentRG[at] += dose.xy; latentB[at] += dose.z;
}`
const settleOf = colour => head + latentBindings + (colour ? splitWGSL(6) : '') + /* wgsl */`
@group(0) @binding(5) var<storage,read> shade: array<f32>;
fn lit(k: u32) -> ${colour ? 'vec3f' : 'f32'} { return ${colour ? 'vec3f(shade[k*3u],shade[k*3u+1u],shade[k*3u+2u])' : 'shade[k]'}; }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(0,batch.count.z,0);
  let size = batch.rest.zw; let dim = vec2u(size);
  if (any(id.xy >= dim)) { return; }
  let aspect = size.x/size.y; let uv = (vec2f(id.xy)+.5)/size;
  var f = batch.frames[0].pose; let cell = batch.count.y;
  var seconds: ${colour ? 'vec3f' : 'f32'};
  if (cell > 1u) {
    let row = u32(ceil(size.x/f32(cell)))+1u; let q = (vec2f(id.xy)+.5)/f32(cell);
    let i = vec2u(q); let w = fract(q); let k = i.y*row+i.x;
    seconds = mix(mix(lit(k),lit(k+1u),w.x),mix(lit(k+row),lit(k+row+1u),w.x),w.y);
  } else { seconds = lit(id.y*dim.x+id.x); }
  if (${colour ? 'all(seconds <= vec3f(0))' : 'seconds <= 0.0'}) { return; }
  let point = onBoard(uv,aspect,&f);
  let ray = image(point.xyz,paperNormal(uv,aspect,&f),&f);
  let light = throughLens(negative,smp,ray.uv,ray.radius,footprint(f),${taps},0.0);
  deposit(id.y*dim.x+id.x,${colour ? 'throughGels(light,seconds)' : 'light*seconds'}*ray.gain,f.light.w);
}`
const settleCode = settleOf(false), settleColour = settleOf(true)
// Moving paper. Every step integrates over the lens and along the path at the
// same time, so a streak is continuous however far the sheet travels.
const movingOf = colour => head + latentBindings + (colour ? splitWGSL(6) : '') + /* wgsl */`
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(0,batch.count.z,0);
  let size = batch.rest.zw; let dim = vec2u(size);
  if (any(id.xy >= dim)) { return; }
  let aspect = size.x/size.y; let uv = (vec2f(id.xy)+.5)/size;
  let film = vec2f(textureDimensions(negative)); let round = vec2f(1,film.x/film.y);
  // Where no curl reaches, the sheet lies still all the while.
  if (batch.rest.x > .5 && !liftedBy(uv,aspect,batch.corners,batch.edges)) {
    var f = batch.frames[0].pose; let p = onBoard(uv,aspect,&f); let ray = image(p.xyz,vec3f(0,0,1),&f);
    let open = visibleBetween(p.xyz,p.xyz,vec3f(0,0,f.lens.x),f.lens.w,vec3f(0,0,f.lens.x),f.lens.w,.6/size.x,-1,true);
    let light = throughLens(negative,smp,ray.uv,ray.radius,footprint(f),${taps},0.0);
    deposit(id.y*dim.x+id.x,${colour ? 'throughGels(light,colourBetween(p.xyz,p.xyz,vec3f(0,0,f.lens.x),f.lens.w,vec3f(0,0,f.lens.x),f.lens.w,.6/size.x,-1,true))' : 'light'}*ray.gain*open*batch.rest.y,f.light.w); return;
  }
  var total = vec4f(0);
  for (var i=0u; i<batch.count.x; i++) {
    slot = i; var f = batch.frames[i].pose; var g = atEnd(f);
    let p = onBoard(uv,aspect,&f); let q = onBoard(uv,aspect,&g);
    let n = paperNormal(uv,aspect,&f);
    let a = image(p.xyz,n,&f); let b = image(q.xyz,n,&g);
    let low = min(a.uv,b.uv); let high = max(a.uv,b.uv); let pad = max(a.radius,b.radius)*round+.002;
    if (any(high < -pad) || any(low > 1.0+pad)) { continue; }
    let path = (b.uv-a.uv)*film; let blur = max(a.radius,b.radius)*film.x;
    // Out of focus, one ring of samples no longer hides the pattern.
    let taps = clamp(i32(length(path)/1.6+blur*blur*2.0+blur*3.0)+1,1,select(32,72,blur > 1.6));
    let gap = max(length(path)/f32(taps)*.8,blur*sqrt(PI/f32(taps))*.8);
    let lod = log2(max(footprint(f),gap));
    // Signed, so that a focus pull passes through the sharp picture.
    let ra = a.radius*sign(1.0-(f.lens.x-p.z)*f.lens.z+1e-6); let rb = b.radius*sign(1.0-(g.lens.x-q.z)*g.lens.z+1e-6);
    var light = vec4f(0); var weight = 0.0;
    for (var j=0; j<taps; j++) {
      let t = (f32(j)+.5)/f32(taps); let turn = f32(j)*2.39996+f32(i)*1.94;
      let s = fract(f32(j)*.61803+f32(i)*.38197+.5); let r = sqrt(s)*mix(ra,rb,t)*round;
      let w = 1.0-.55*smoothstep(.62,1.0,s); weight += w;
      light += w*textureSampleLevel(negative,smp,mix(a.uv,b.uv,t)+vec2f(cos(turn),sin(turn))*r,lod);
    }
    let open = visibleBetween(p.xyz,q.xyz,vec3f(0,0,f.lens.x),f.lens.w,vec3f(0,0,g.lens.x),g.lens.w,.6/size.x,-1,true);
    total += ${colour ? 'throughGels(light/weight,colourBetween(p.xyz,q.xyz,vec3f(0,0,f.lens.x),f.lens.w,vec3f(0,0,g.lens.x),g.lens.w,.6/size.x,-1,true))' : 'light/weight'}*.5*(a.gain+b.gain)*open*f.light.y;
  }
  deposit(id.y*dim.x+id.x,total,batch.frames[0].pose.light.w);
}`
const movingCode = movingOf(false), movingColour = movingOf(true)

// Every spot of the sheet keeps its own development time for each of the three
// layers, and how long it has been in acid. Stop bath soaks down through the
// layers in one to two seconds, and goes on working in a sheet lifted out again.
// acid: how much of it each spot took up. Along the surface a spot is partly
// under, or the edge of the stop bath would show the steps of this grid.
const cells = 1280, dips = 24
const soakCode = bathWGSL + /* wgsl */`
struct Dip { a: Carry, b: Carry, time: vec4f } // time: development 0 to 1, seconds, seconds before it
struct Dips { info: vec4f, list: array<Dip,${dips}> } // number, columns, rows, seed
@group(0) @binding(0) var<storage,read> dips: Dips;
@group(0) @binding(1) var<storage,read_write> bath: array<vec4f>;
@group(0) @binding(2) var<storage,read_write> acid: array<f32>;
fn mixed(a: Carry, b: Carry, t: f32) -> Carry { return Carry(mix(a.at,b.at,t),mix(a.hold,b.hold,t),mix(a.tray,b.tray,t),b.way); }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(dips.info.yz);
  if (any(id.xy >= size)) { return; }
  let uv = vec2f(id.xy)/(dips.info.yz-1.0); let k = id.y*size.x+id.x; var now = bath[k]; var held = acid[k];
  for (var i=0u; i<u32(dips.info.x); i++) {
    let d = dips.list[i];
    for (var j=0; j<4; j++) {
      let c = mixed(d.a,d.b,(f32(j)+.5)/4.0); let at = carried(uv,c); let p = at[0];
      let half = c.way.zw+${trays.margin}; let q = abs(p.xy-vec2f(c.tray.z,0));
      // The surface is never quite still while a sheet goes in. It sways slowly,
      // so a sheet held half under does not keep one hard line.
      let sway = dips.info.w+(d.time.z+d.time.y*(f32(j)+.5)/4.0)*1.3;
      let wave = .0022*sin(p.x*23.0+p.y*9.0+sway)+.0016*sin(p.y*41.0-p.x*13.0-sway*1.7);
      // Water clings to the paper a little above and below its level. Where the
      // sheet lies nearly flat, one spot of the grid spans less height than that.
      let edge = .0005+.9*length(at[1].xy)/dips.info.y;
      let under = select(0.0,smoothstep(-edge,edge,wave-p.z),all(q < half));
      held = max(held,under); now.w += d.time.y*.25*(under+(1.0-under)*.35*held);
      now += vec4f(d.time.x*.25*exp(-pow(vec3f(now.w)/vec3f(1.0,1.3,1.6),vec3f(2.0))),0);
    }
  }
  bath[k] = now; acid[k] = held;
}`

// Kinetics and chemistry, then a spectral view of the dyes on the paper base.
const developCode = /* wgsl */`
const AREA = array<f32,3>(${cloudArea.map(v => v.toFixed(4)).join(',')});
@group(0) @binding(0) var<storage,read> latentRG: array<vec2f>;
@group(0) @binding(1) var<storage,read> latentB: array<f32>;
@group(0) @binding(2) var<storage,read> curves: array<vec4f>;
@group(0) @binding(3) var<storage,read> bands: array<vec4f>;
@group(0) @binding(4) var dest: texture_storage_2d<rgba16float,write>;
@group(0) @binding(5) var<storage,read> bath: array<vec4f>;
@group(0) @binding(6) var<uniform> k: array<vec4f,4>; // width height columns colour | grade reversal seed range0 | range1 size viewgain step | first column, row
fn timeAt(uv: vec2f) -> vec3f {
  let n = vec2u(u32(k[0].z),arrayLength(&bath)/u32(k[0].z)); let p = saturate(uv)*(vec2f(n)-1.0);
  let i = min(vec2u(p),n-2u); let f = p-vec2f(i); let at = i.y*n.x+i.x;
  return mix(mix(bath[at],bath[at+1u],f.x),mix(bath[at+n.x],bath[at+n.x+1u],f.x),f.y).xyz;
}
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453); }
fn bells(q: vec2u, layer: u32) -> vec4f {
  var v = vec4u(q,layer,0x9e3779b9u)*1664525u+1013904223u;
  v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z; v ^= v>>vec4u(16u);
  v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z;
  let u = (vec4f(v>>vec4u(8u))+.5)/16777216.0; let r = sqrt(-2.0*log(u.xz)); let a = 6.2831853*u.yw;
  return vec4f(r.x*cos(a.x),r.x*sin(a.x),r.y*cos(a.y),r.y*sin(a.y));
}
fn cloud(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),u.x),mix(hash(i+vec2f(0,1)),hash(i+vec2f(1,1)),u.x),u.y);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) at: vec3u) {
  let id = at+vec3u(vec2u(k[3].xy),0); let size = textureDimensions(dest);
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
  let time = timeAt((vec2f(id.xy)+.5)/vec2f(size));
  let colour = k[0].w > .5;
  // Grain of the paper itself: the number of its crystals in one pixel. See
  // grain.js, which goes on from here under the magnifier.
  let own = bells(id.xy,u32(s*65536.0))*f32(full.x)/250000.0/f32(step);
  let h = dose/6.0; // relative to the reference grey exposure
  if (!colour) {
    let contrast = 1.7+.6*k[1].x;
    // 4.34 places a grey card at 18.4% reflectance on every grade.
    let x = 4.34*pow(max(h.x,1e-6),contrast);
    let full_density = -log(.008+.94/(1.0+x))/2.302585;
    let start = .045+.2/(1.0+1.6*h.x)-stir*.05;
    let t = saturate((time.x-start)/(1.0-start));
    let d = (full_density-${silverBase})*(1.0-exp(-3.7*t))/(1.0-exp(-3.7))+${silverBase};
    let r = pow(10.0,-max(0.0,d+own.x*.4343*sqrt(max(0.0,d-${silverBase})*1.1513*${silverArea.toFixed(5)})));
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
    let t = saturate((time[c]-start)/(1.0-start));
    density[c] = d*(1.0-exp(-3.7*t))/(1.0-exp(-3.7));
    let l = density[c]*1.1513;
    density[c] = max(0.0,density[c]+own[c]*.4343*sqrt(l*AREA[c]*max(0.0,1.0-l/2.65)));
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

// The same print once more for the file: from the light in the paper to 16-bit
// sRGB, with nothing rounded in between.
const exportCode = developCode
  .replace('var dest: texture_storage_2d<rgba16float,write>;', `var<storage,read_write> file: array<vec2u>;
fn put(at: vec2u, light: vec3f) {
  let v = clamp(light,vec3f(0),vec3f(1));
  let e = vec3u(select(12.92*v,1.055*pow(v,vec3f(1.0/2.4))-.055,v > vec3f(.0031308))*65535.0+.5);
  file[(at.y-u32(k[3].y))*u32(k[0].x)+at.x] = vec2u(e.r|(e.g<<16u),e.b);
}`)
  .replace('textureDimensions(dest)', 'vec2u(k[0].xy)').replaceAll(/textureStore\(dest,id\.xy,vec4f\((.+?),\w+\)\)/g, 'put(id.xy,$1)')

// The long side of the frame spans the long side of the sheet at 1×. An upright
// photograph stands upright under the lens, so its picture is narrower.
const enlargerOf = s => { const e = enlarger(formats[s.format].width, s.zoom, s.focus, s.aperture); e.width *= Math.min(1, s.frame ?? 1.5); return e }
// The colour pad in CC units of [cyan, magenta, yellow]. Toward warm removes
// yellow light filtration, as at a colour head.
export const headOffset = s => [0, -40 * (s.tint ?? 0), -40 * (s.warm ?? 0)]
// For a point of the sheet: its place on the film, how far the lens spreads a
// point there (deviation², µm on the film), and the light. As image() in optics.js.
export function filmSpot(s, film) {
  const e = enlargerOf(s), c = Math.cos(s.angle), n = Math.sin(s.angle), aspect = s.aspect, frame = s.frame ?? 1.5, cloud = (s.color ? cloudSigma : silverSigma) * (film.grain?.size ?? 1)
  return (u, v) => {
    const [a, b, z] = deform(u, v, aspect, s.bend), x = a - .5, y = (b - .5) / aspect, px = s.x + c * x - n * y, py = s.y + n * x + c * y
    const drop = e.height - z, k = e.height / drop / e.width
    const cone = e.aperture * Math.abs(1 - drop * e.power) * k, wave = .42 * 2.2e-6 * e.height / e.aperture / e.width
    return [(px * k + .5) * film.width, (py * k * frame + .5) * film.height, cloud ** 2 + (cone * cone + wave * wave) * (film.width / 2) ** 2, e.gain * (e.height / drop) ** 2]
  }
}
export const lensHeight = s => enlargerOf(s).height
// How far the lens stands from where it is sharp, in mm.
export const lensShift = (format, focus) => enlarger(formats[format].width, 1, focus, 8).shift

// Pack a timeline state into the shared Frame layout.
export function packFrame(s, end = s, seconds = 0) {
  const f = new Float32Array(frameFloats)
  const e = enlargerOf(s), z = end === s ? e : enlargerOf(end)
  const a = s.bend, b = end.bend
  f.set([s.x, s.y, s.angle, a[8], ...a.slice(0, 4), e.height, e.width, e.power, e.aperture, e.gain, seconds, 0, Number(!!s.color),
    end.x, end.y, end.angle, b[8], b[9], b[10], Number(!isFlat(a) || !isFlat(b)), z.gain, ...a.slice(4, 8), ...b.slice(0, 8),
    z.height, z.width, z.power, z.aperture, s.frame ?? 1.5])
  f[41] = (s.tools?.findLastIndex(t => t) ?? -1) + 1
  // The curls of each cel, as those of the paper.
  for (const i of celSlots) {
    const t = s.tools?.[i], u = end.tools?.[i] ?? t, c = t?.bend ?? flatSheet, d = u?.bend ?? c
    f.set([...c.slice(0, 8), ...d.slice(0, 8), c[8], d[8], d[9], d[10], shapes[i].aspect, shapes[i].width, Number(!isFlat(c) || !isFlat(d)), .5 * ((t?.neg ?? 0) + (u?.neg ?? 0))], curlsOf(i))
  }
  s.tools?.forEach((t, i) => {
    if (!t) return
    const u = end.tools?.[i] ?? t, o = poseFloats + i * toolFloats, shape = shapes[i] ?? shapes[0]
    const lit = inBeam(t, shape, e, e.width, s.frame ?? 1.5) || ((u !== t || z !== e) && inBeam(u, shape, z, z.width, s.frame ?? 1.5))
    f.set([t.x, t.y, t.z, t.scale, Math.cos(t.angle), Math.sin(t.angle), shape.thick / 250, shape.kind,
      u.x, u.y, u.z, u.scale, Math.cos(u.angle), Math.sin(u.angle), Number(lit), shape.reach, t.spread ?? 0, u.spread ?? 0, shape.gel ?? 0, shape.cel ?? 0,
      t.neg ?? 0, u.neg ?? 0, feather(shape.kind, t.soft ?? 0, t.scale), feather(shape.kind, u.soft ?? 0, u.scale)], o)
  })
  return f
}
export async function createEngine() {
  const device = await openDevice()
  const kit = createKit(device)
  const negative = createNegative(kit), plants = drawPlants(kit), leaves = [plants.edge, plants.soft, kit.linear]
  // Every sheet is the same: 250 mm long, in proportions of 3 to 2.
  const width = 4096, height = 2731
  const none = blankCel(kit)
  const pictures = celSlots.map(() => none), celViews = () => pictures.map(t => t.createView({ dimension: '2d-array' }))
  let shades // on the cel; and the seconds of light in three colors, made when needed
  let latentRG, latentB, print, proof, shade, bath, acid, printCurves, printBands, seed = 1
  let jobs = [], joiner = null, group = null, lit = null
  let queue = [], moving = false, open = null, cell = 1, tinted = false, stockKey = '', format = '', filtration = { pack: [0, 0, 0], filed: false }
  const frames = device.createBuffer({ size: (header + capacity * frameFloats) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })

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

  const rowsOf = () => Math.max(2, Math.ceil(cells * height / width))
  function allocate() {
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    latentRG = device.createBuffer({ size: width * height * 8, usage })
    latentB = device.createBuffer({ size: width * height * 4, usage })
    shade = device.createBuffer({ size: (width + 1) * (height + 1) * 4, usage })
    bath = device.createBuffer({ size: cells * rowsOf() * 16, usage }); acid = device.createBuffer({ size: cells * rowsOf() * 4, usage })
    print = kit.texture(width, height, { label: 'Finished print', mips: mipCount(width, height), usage: GPUTextureUsage.COPY_SRC })
    proof = kit.texture(Math.ceil(width / 3), Math.ceil(height / 3), { label: 'Print in the tray' })
  }

  // Put another negative in the enlarger. The sheet stays, with all the light it
  // has seen. The source may be a film from stash.js.
  async function load(source, size, options) {
    if (latentRG) await settled(); else { allocate(); clear() }
    await setStocks(options.film, options.paper)
    negative.coarsen(options.grain)
    if (source.film) await negative.put(source.film)
    else await negative.load(source, size.width, size.height, options.tone, options.clean)
    format = options.format
    await negative.develop(format)
    lit = null
  }
  // Finish the exposure through the old negative before it changes, in small
  // pieces as always.
  async function settled() {
    commit()
    while (jobs.length) { work(40); await device.queue.onSubmittedWorkDone() }
  }
  // Another picture on a cel, or none.
  async function setCel(slot, image) {
    if (latentRG) await settled()
    const n = shapes[slot].cel, old = pictures[n]
    pictures[n] = image ? layPicture(kit, image) : none
    const all = around(image?.width ?? 3, image?.height ?? 2)
    shapeCel(image ? all.width / all.height : 1.5, slot)
    drop(old)
  }
  // Two cels can carry the same picture. It goes with the last of them, and not
  // before the light which was to fall through it has been added up.
  async function drop(old) {
    if (old === none) return
    do await device.queue.onSubmittedWorkDone(); while (jobs.length && await new Promise(done => setTimeout(done, 100, true)))
    if (!pictures.includes(old)) old.destroy()
  }
  function copyCel(from, to) { pictures[shapes[to].cel] = pictures[shapes[from].cel]; shapeCel(shapes[from].aspect, to) }
  // Its negative is made when it is first asked for.
  function turnCel(slot) {
    const old = pictures[shapes[slot].cel]
    if (old === none || !turnable(old)) return
    const both = turnPicture(kit, old)
    pictures.forEach((p, i) => { if (p === old) pictures[i] = both })
    drop(old)
  }
  async function restock(options) {
    await settled()
    await setStocks(options.film, options.paper)
    negative.coarsen(options.grain)
    format = options.format
    await negative.develop(format)
    lit = null
  }
  // offset: CC units added to the neutral pack, [cyan, magenta, yellow].
  function mixture(offset, filed) {
    const pack = negative.stocks.pack.map((v, i) => v + offset[i])
    // A head cannot remove filtration it does not have. Add it to the others.
    const low = Math.min(0, ...pack)
    // Changing a filter also changes the light. Hold print density by
    // weighing the three layers as the eye does.
    const { film, paper } = negative.stocks, card = film.couple([0, 0, 0])
    const light = p => paperExposure(film, paper, card, headTransmission(p))
    const next = pack.map(v => v - low), now = light(next), then = light(negative.stocks.pack)
    const level = Math.exp([.25, .65, .1].reduce((t, w, i) => t - w * Math.log(now[i] / then[i]), 0))
    return { pack: next, filed, level }
  }
  // Turn the filters for the eye. The paper gets the same light in its turn,
  // when the integral reaches this moment.
  function filter(state = {}, filed = false, draft = false) {
    if (filed !== filtration.filed) { commit(); lit = null }
    filtration = mixture(headOffset(state), filed)
    negative.show(filtration, draft)
    return filtration.pack
  }

  function clear() {
    jobs = []; joiner = group = lit = null; queue = []; moving = false; open = null; seed = Math.random() * 40
    if (!latentRG) return
    const encoder = device.createCommandEncoder()
    encoder.clearBuffer(latentRG); encoder.clearBuffer(latentB); encoder.clearBuffer(shade); encoder.clearBuffer(bath); encoder.clearBuffer(acid); soaking = 0; if (shades) encoder.clearBuffer(shades)
    device.queue.submit([encoder.finish()])
  }
  // The integral is cut into short slices which run between frames, so light
  // and hands stay fluid however much there is to compute. Costs are typical
  // milliseconds for one time step over the whole sheet.
  const cost = { 'Shade': .17, 'Shade finely': 2.7, 'Expose moving paper': 12, 'Expose paper': 12,
    'Shade colors': .5, 'Shade colors finely': 5.5, 'Expose moving paper in colors': 16, 'Expose paper in colors': 13 }
  let heavy = 1
  function job(label, code, resources, w, h, list, after) {
    const data = new Float32Array(header + list.length * frameFloats), first = list[0]
    // Only tools in the light count, so send those and nothing of the others.
    let most = 0, still = true
    list.forEach((f, i) => {
      const at = header + i * frameFloats; let n = 0
      data.set(f.subarray(0, poseFloats), at)
      for (let o = poseFloats; o < frameFloats; o += toolFloats) if (f[o + 7] && f[o + 14]) data.set(f.subarray(o, o + toolFloats), at + poseFloats + n++ * toolFloats)
      most = Math.max(most, n)
      still &&= rests(first, f)
      for (let k = 0; k < 4; k++) { data[8 + k] = Math.max(data[8 + k], f[4 + k], f[28 + k]); data[12 + k] = Math.max(data[12 + k], f[24 + k], f[32 + k]) }
      data[5] += f[13]
    })
    new Uint32Array(data.buffer, 0, 4).set([list.length, cell, 0, most]); data.set([Number(still), data[5], width, height], 4)
    const rows = Math.ceil(h / 8)
    jobs.push({ label, code, resources, w, rows, data, after, row: 0, each: cost[label] * (label.startsWith('Expose moving') ? heavy : 1) * list.length / rows })
  }
  // Whether nothing but curls moves within step f, nor since step a.
  const rests = (a, f) => {
    for (const [i, j] of [[0, 16], [1, 17], [2, 18], [8, 36], [9, 37], [10, 38], [11, 39], [12, 23]]) if (f[i] !== a[i] || f[j] !== f[i]) return false
    if (f[3] || f[19]) return false
    for (const i of celSlots) if (f[poseFloats + i * toolFloats + 14]) for (let k = 0, o = curlsOf(i); k < perCel; k++) if (f[o + k] !== a[o + k] || k < 8 && f[o + k] !== f[o + k + 8]) return false
    for (let o = poseFloats; o < frameFloats; o += toolFloats) {
      const lit = f[o + 7] && f[o + 14]
      if (lit !== (a[o + 7] && a[o + 14])) return false
      if (lit) for (let k = 0; k < toolFloats; k++) if (f[o + k] !== a[o + k]) return false
    }
    return !moves(f, [...Array(toolSlots).keys()].filter(i => f[poseFloats + i * toolFloats + 7] && f[poseFloats + i * toolFloats + 14]))
  }
  // Run up to about `ms` of the backlog, in order.
  function work(ms = Infinity) {
    while (jobs.length && ms > 0) {
      const j = jobs[0], n = Math.min(j.rows - j.row, Math.max(1, Math.floor(ms / j.each)))
      const encoder = device.createCommandEncoder()
      let used = []
      if (j.filter) used = negative.project(encoder, j.filter, j.row * 8, n * 8, j.row + n >= j.rows)
      else {
        new Uint32Array(j.data.buffer, 8, 1)[0] = j.row * 8
        device.queue.writeBuffer(frames, 0, j.data)
        kit.compute(encoder, j.label, j.code, j.resources, j.w, n * 8)
      }
      j.row += n; ms -= n * j.each
      if (j.row >= j.rows) { j.after?.(encoder); jobs.shift() }
      device.queue.submit([encoder.finish()])
      if (used.length) device.queue.onSubmittedWorkDone().then(() => used.forEach(b => b.destroy()))
    }
  }
  // Turn queued time steps into work for the GPU.
  function flush() {
    if (!queue.length) return
    if (moving && tinted) job('Expose moving paper in colors', movingColour, [frames, negative.light, kit.linear, latentRG, latentB, null, ...negative.split, ...leaves, ...celViews()], width, height, queue)
    else if (moving) job('Expose moving paper', movingCode, [frames, negative.light, kit.linear, latentRG, latentB, null, null, null, ...leaves], width, height, queue)
    else {
      const n = cell > 1 ? 1 : 0
      if (tinted) shades ??= device.createBuffer({ size: (width + 1) * (height + 1) * 12, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
      job((tinted ? 'Shade colors' : 'Shade') + (cell > 1 ? '' : ' finely'), tinted ? shadeColour : shadeCode, [frames, null, tinted ? shades : shade, null, null, null, null, null, ...leaves, ...tinted ? celViews() : []], Math.ceil(width / cell) + n, Math.ceil(height / cell) + n, queue)
      open = queue[0]
    }
    queue = []; moving = false; heavy = 1
  }
  // Multiply the collected light time by the image and add it to the sheet.
  function commit() {
    joiner?.flush().forEach(s => colour(...s))
    gather(); close()
  }
  function close() {
    flush()
    if (!open) return
    if (tinted) job('Expose paper in colors', settleColour, [frames, negative.light, kit.linear, latentRG, latentB, shades, ...negative.split], width, height, [open], encoder => encoder.clearBuffer(shades))
    else job('Expose paper', settleCode, [frames, negative.light, kit.linear, latentRG, latentB, shade], width, height, [open], encoder => encoder.clearBuffer(shade))
    open = null
  }
  // Take one interval of the timeline.
  function expose(a, b, seconds) {
    if (!(seconds > 0)) return
    joiner ??= new Joiner(.3 / Math.max(width, height))
    joiner.push([a, b, seconds]).forEach(s => colour(...s))
  }
  // Every step needs the picture as the filters coloured it at that time. While
  // they turn, steps within 4 CC share one picture made with their mean. That
  // is exact to about .001 stop wherever nothing else moves.
  function colour(a, b, seconds) {
    const p = headOffset(a), q = headOffset(b), span = Math.max(...q.map((v, i) => Math.abs(v - p[i])))
    if (!b.color || span < .01) { gather(); aim(b.color ? q : lit ?? q); integrate(a, b, seconds); return }
    const parts = Math.ceil(span / 3.9)
    for (let i = 0; i < parts; i++) share(between(a, b, i / parts), i + 1 === parts ? b : between(a, b, (i + 1) / parts), seconds / parts)
  }
  function share(a, b, seconds) {
    const ends = [headOffset(a), headOffset(b), ...(group ? [group.low, group.high] : [])]
    const low = ends[0].map((_, i) => Math.min(...ends.map(e => e[i]))), high = ends[0].map((_, i) => Math.max(...ends.map(e => e[i])))
    if (group && (group.list.length > 63 || high.some((v, i) => v - low[i] > 4))) { gather(); share(a, b, seconds); return }
    group ??= { sum: [0, 0, 0], time: 0, list: [] }
    group.low = low; group.high = high; group.time += seconds
    group.sum = group.sum.map((v, i) => v + (ends[0][i] + ends[1][i]) / 2 * seconds)
    group.list.push([a, b, seconds])
  }
  function gather() {
    if (!group) return
    const { sum, time, list } = group
    group = null
    aim(sum.map(v => v / time)); list.forEach(s => integrate(...s))
  }
  function aim(offset) {
    if (lit && offset.every((v, i) => Math.abs(v - lit[i]) < .05)) return
    close(); lit = offset; negative.ready()
    const rows = Math.ceil(negative.height / 8)
    jobs.push({ filter: mixture(offset, filtration.filed), rows, row: 0, each: 13 / rows })
  }
  function integrate(a, b, seconds) {
    const own = { aspect: width / height, frame: negative.aspect }
    a = { ...a, ...own }; b = { ...b, ...own }
    const travel = (Math.hypot(b.x - a.x, b.y - a.y) + Math.abs(b.angle - a.angle) * .7
      + a.bend.reduce((t, v, i) => t + (i < 9 ? Math.abs(b.bend[i] - v) * (i < 8 ? .9 : .3) : 0), 0)) * Math.max(width, height)
    const from = enlargerOf(a), then = enlargerOf(b), lens = Math.min(from.height, then.height)
    // How far the optics carry and blur a point at the corner of the picture.
    const spot = e => e.aperture * (1 - e.height * e.power)
    const optics = (Math.abs(then.width / from.width - 1) * .5 * Math.hypot(1, 1 / a.frame) + Math.abs(spot(then) - spot(from)) * 24) * Math.max(width, height)
    const fade = Math.abs(Math.log(then.gain / from.gain))
    let sweep = 0
    a.tools?.forEach((t, i) => {
      const u = b.tools?.[i], reach = shapes[i]?.kind === 2 ? .03 : shapes[i]?.reach
      if (!t || !u || t === u) return
      // Near the lens a small movement sweeps the shadow far across the sheet.
      const spread = 1 / Math.max(.08, 1 - Math.max(t.z, u.z) / lens)
      sweep = Math.max(sweep, spread * (Math.hypot(u.x - t.x, u.y - t.y) + Math.abs(u.angle - t.angle) * reach * Math.max(t.scale, u.scale)
        + Math.abs(u.z - t.z) * .5 * spread + Math.abs(u.scale - t.scale) * reach
        + (t.bend && t.bend !== u.bend ? t.bend.reduce((d, v, k) => d + (k < 9 ? Math.abs(u.bend[k] - v) * .9 : 0), 0) * shapes[i].width * t.scale : 0)))
    })
    const paper = travel > .01 || optics > .001 || fade > 1e-6
    // Moving paper: 32 samples span at most 48 pixels. Tools: a straight
    // sweep is exact, so only the curve of the path limits the step.
    const steps = Math.max(1, Math.min(200, Math.ceil(Math.max((travel + optics) / 48, sweep / .012, fade / .1))))
    for (let j = 0; j < steps; j++) {
      const p = between(a, b, j / steps), q = j + 1 === steps ? b : between(a, b, (j + 1) / steps)
      const f = packFrame(p, q, seconds / steps)
      const lit = [...Array(toolSlots).keys()].filter(i => f[poseFloats + i * toolFloats + 7] && f[poseFloats + i * toolFloats + 14])
      // Filters and the cel need the light of each color by itself.
      const color = lit.some(i => shapes[i].film)
      if (color !== tinted) { close(); tinted = color }
      if (paper) {
        if (!moving) { close(); moving = true }
        queue.push(f)
        const soft = Math.max(Math.abs(spot(from)), Math.abs(spot(then))) * width
        if (soft > 1.6) heavy = Math.max(heavy, Math.min(72, soft * soft * 2 + soft * 3) / 16)
      } else {
        // Shadows from tools well above the sheet are far softer than 4 pixels.
        const top = peak(p.bend, a.aspect), blur = z => (z - top) / (f[8] - top) * f[11] * width
        const soft = lit.every(i => Math.min(blur(f[poseFloats + i * toolFloats + 2]), blur(f[poseFloats + i * toolFloats + 10])) > 9)
        const size = soft ? coarse : 1
        if (moving || size !== cell || (open ?? queue[0]) && !same(open ?? queue[0], f)) { moving ? flush() : close(); cell = size }
        const prev = queue.at(-1)
        // Nothing moves in the light: lengthen the previous step.
        if (prev && !moves(prev, lit) && !moves(f, lit) && lit.every(i => !isCel(i) || prev.subarray(curlsOf(i), curlsOf(i) + perCel).every((v, k) => v === f[curlsOf(i) + k])) && prev.subarray(poseFloats).every((v, i) => v === f[poseFloats + i] || !lit.includes(Math.floor(i / toolFloats)) && !prev[poseFloats + i - i % toolFloats + 14])) { prev[13] += f[13]; continue }
        queue.push(f)
      }
      if (queue.length === capacity) flush()
    }
  }
  const same = (a, b) => a.subarray(0, 28).every((v, i) => v === b[i] || i === 13 || i === 14)
  const moves = (f, lit) => lit.some(i => {
    const o = poseFloats + i * toolFloats
    if (isCel(i)) for (let k = 0, c = curlsOf(i); k < 8; k++) if (f[c + k] !== f[c + 8 + k] || f[c + 16] !== f[c + 17]) return true
    for (let k = 0; k < 4; k++) if (f[o + k] !== f[o + 8 + k]) return true
    return f[o + 4] !== f[o + 12] || f[o + 16] !== f[o + 17] || f[o + 20] !== f[o + 21] || f[o + 22] !== f[o + 23]
  })

  // The sheet in its trays: a list of [from, to, development, seconds], where
  // from and to are shapes of bath.js.
  const dipping = device.createBuffer({ size: 16 + dips * 144, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  let soaking = 0 // seconds in the trays so far
  function soak(list) {
    for (let n = 0; n < list.length; n += dips) {
      const part = list.slice(n, n + dips), data = new Float32Array(4 + part.length * 36)
      data.set([part.length, cells, rowsOf(), seed])
      part.forEach(([a, b, time, seconds], i) => { data.set([...a, ...b, time, seconds, soaking % (20 * Math.PI / 1.3), 0], 4 + i * 36); soaking += seconds })
      device.queue.writeBuffer(dipping, 0, data)
      const encoder = device.createCommandEncoder()
      kit.compute(encoder, 'Soak', soakCode, [dipping, bath, acid], cells, rowsOf())
      device.queue.submit([encoder.finish()])
    }
  }
  // full: the finished print. part: only a piece of it, as [x0, y0, x1, y1] from
  // 0 to 1, for a close look at a sheet still in the developer.
  let finished // how the whole sheet was developed
  function develop(state, full, part) {
    if (full) { commit(); work() }
    const fine = full || !!part, dest = fine ? print : proof
    const p = negative.stocks.paper
    const from = part ? [Math.floor(part[0] * width / 8) * 8, Math.floor(part[1] * height / 8) * 8] : [0, 0]
    const size = part ? [Math.ceil(part[2] * width) - from[0], Math.ceil(part[3] * height) - from[1]] : [dest.width, dest.height]
    const how = [width, height, cells, Number(!!state.color), state.grade, Number(p.reversal), seed, p.range[0], p.range[1], p.size, p.gain, fine ? 1 : 3]
    if (full) finished = how
    const u = kit.uniform([...how, ...from, 0, 0])
    const encoder = device.createCommandEncoder()
    kit.compute(encoder, 'Develop print', developCode, [latentRG, latentB, printCurves, printBands, fine ? kit.level(print, 0) : proof, bath, u], ...size)
    if (full) kit.buildMips(encoder, print)
    device.queue.submit([encoder.finish()])
    device.queue.onSubmittedWorkDone().then(() => u.destroy())
  }

  // What a magnifier finds on this print. See grain.js.
  let noise = { key: '' }
  function grain(traces, state) {
    const stocks = negative.stocks, key = [stockKey, state.color, state.grade, stocks.pack.map(v => v.toFixed(1)), negative.look().grain.strength].join('/')
    if (key !== noise.key) noise = { key, table: printNoise(stocks, state, negative.look().grain.strength), dyes: dyeBands(stocks.paper, state.color), cube: dyeCube(stocks.paper, state.color) }
    return grainOf(traces, { micron: negative.look().micron, pitch: 250000 / width, table: noise.table, dyes: noise.dyes, cube: noise.cube, cloud: (state.color ? cloudSigma : silverSigma) * negative.look().grain.size, color: state.color, seed: Math.floor(seed * 4096) })
  }
  // Note where on the film the light for each part of the sheet comes from.
  const note = (t, s, seconds) => trace(t, seconds, filmSpot(s, negative.look()))

  // All work is handed to the GPU at once, before the sheet can change. The
  // rest follows piece by piece, and a worker packs the file.
  async function exportPNG() {
    const rows = 256, size = width * rows * 8, use = GPUBufferUsage
    const out = device.createBuffer({ size, usage: use.STORAGE | use.COPY_SRC }), trash = [out], pieces = []
    const encoder = device.createCommandEncoder()
    for (let y = 0; y < height; y += rows) {
      const n = Math.min(rows, height - y), u = kit.uniform([...finished, 0, y, 0, 0]), piece = device.createBuffer({ size: width * n * 8, usage: use.MAP_READ | use.COPY_DST })
      kit.compute(encoder, 'Print for the file', exportCode, [latentRG, latentB, printCurves, printBands, out, bath, u], width, n)
      encoder.copyBufferToBuffer(out, 0, piece, 0, width * n * 8)
      trash.push(u, piece); pieces.push(piece)
    }
    device.queue.submit([encoder.finish()])
    const worker = new Worker(import.meta.resolve('./png.js'), { type: 'module' })
    try {
      const file = new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => data.blob ? resolve(data.blob) : reject(Error(data.error))
        worker.onerror = e => reject(Error(e.message || 'The file could not be packed'))
      })
      file.catch(() => {}) // reported below, also when a piece fails first
      worker.postMessage({ width, height })
      for (const piece of pieces) {
        await piece.mapAsync(GPUMapMode.READ)
        const data = piece.getMappedRange().slice()
        piece.unmap()
        worker.postMessage({ rows: data }, [data])
      }
      worker.postMessage({})
      return await file
    } finally { worker.terminate(); trash.forEach(b => b.destroy()) }
  }
  const ready = kit.warm([['Shade', shadeCode], ['Expose paper', settleCode], ['Expose moving paper', movingCode], ['Develop print', developCode], ['Soak', soakCode], ['Print for the file', exportCode], ...steps])
  // Rarely needed at once, so nobody waits for these.
  ready.then(() => kit.warm([['Shade colors', shadeColour], ['Expose paper in colors', settleColour], ['Expose moving paper in colors', movingColour]]))
  return { ready, device, kit, plants, load, restock, setCel, copyCel, turnCel, filter, clear, expose, commit, work, soak, develop, exportPNG, grain, note, negative,
    // Milliseconds of typical GPU time still to go.
    get left() { return jobs.reduce((t, j) => t + (j.rows - j.row) * j.each, 0) + (queue.length + (group?.list.length ?? 0)) * 12 + (open ? 12 : 0) },
    get idle() { return !jobs.length && !queue.length && !open && !group && !joiner?.list.length },
    get cels() { return celViews() }, get print() { return print }, get proof() { return proof }, get width() { return width }, get height() { return height },
    get aspect() { return width / height }, get pack() { return filtration.pack }, get latent() { return [latentRG, latentB] } }
}
