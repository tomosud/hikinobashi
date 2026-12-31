// Colour in the way of the light: three filters, and a cel which carries any
// picture you like.
//
// The spectrum is parted into three bands, red, green and blue, which add up to
// all of it. A sheet is described by how much of each band it lets through, so
// the light on the paper is a plain sum over the bands, however the sheets move,
// overlap or blur. The cuts are where the bands, seen in daylight, look like the
// red, green and blue of sRGB. So a cel held against a window has the colours
// of its picture. They are made up, close to a set of dichroic filters for
// additive printing, and not measured from any real one.
import { invert, viewingWeights } from './film.js'
import { daylight, wavelengths } from './spectra.js'

export const cuts = [490, 590], slope = 4 // nm
const step = (nm, cut) => 1 / (1 + Math.exp((cut - nm) / slope))
export const bands = [nm => step(nm, cuts[0]) * step(nm, cuts[1]), nm => step(nm, cuts[0]) * (1 - step(nm, cuts[1])), nm => 1 - step(nm, cuts[0])]
const day = viewingWeights(daylight(6504))
// Linear sRGB of daylight behind a sheet, from its three bands, and back.
export const toSeen = [0, 1, 2].map(r => bands.map(f => day[r].reduce((t, v, i) => t + v * f(wavelengths[i]), 0)))
export const fromSeen = invert(toSeen)
// What the three filters pass, and what still gets through of the rest.
export const passes = .9, leaks = .002
export const gelBands = i => [0, 1, 2].map(k => k === i ? passes : leaks)
// Black and white paper sees blue best, green less and red not at all.
export const greyPaper = wavelengths.map(nm => Math.exp(-.5 * ((nm - 440) / 40) ** 2) + .4 * Math.exp(-.5 * ((nm - 540) / 18) ** 2))

const n = v => { const s = v.toFixed(6); return s.includes('.') ? s : s + '.0' }
const matrix = m => `mat3x3f(${[0, 1, 2].map(c => m.map(r => n(r[c])).join(',')).join(',')})`
export const gelWGSL = /* wgsl */`
const TO_SEEN = ${matrix(toSeen)};
const FROM_SEEN = ${matrix(fromSeen)};
fn gelBands(i: i32) -> vec3f { return select(vec3f(${leaks}),vec3f(${passes}),vec3i(0,1,2) == vec3i(i-1)); }
// A colour as you see it behind a sheet which passes these shares of the bands.
fn stained(c: vec3f, w: vec3f) -> vec3f { return max(vec3f(0),TO_SEEN*((FROM_SEEN*c)*w)); }
`

// The light for the paper is kept as one number for each of its layers. How that
// light is divided among the bands depends on the negative. Three numbers for
// three dyes: so the dyes follow from the light, and the bands from the dyes.
// That is worked out here for a fine grid of lights, with all 81 wavelengths.
export const splitSize = 32
export const splitCode = /* wgsl */`
@group(0) @binding(0) var<storage,read> bands: array<vec4f>;
@group(0) @binding(1) var dest: texture_storage_3d<rgba16float,write>;
@group(0) @binding(2) var<uniform> k: array<vec4f,4>; // log2 of the least light, gain | of the most | densest dyes | share of each band for silver paper
fn inBand(i: u32, which: u32) -> f32 {
  let nm = 380.0+5.0*f32(i); let a = 1.0/(1.0+exp((${cuts[0]}.0-nm)/${slope}.0)); let b = 1.0/(1.0+exp((${cuts[1]}.0-nm)/${slope}.0));
  return vec3f(a*b,a*(1.0-b),1.0-a)[which];
}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = ${splitSize}u; if (any(id >= vec3u(n,n,n*3u))) { return; }
  let which = id.z/n; let at = vec3f(vec3u(id.xy,id.z%n))/f32(n-1u); let goal = mix(k[0].xyz,k[1].xyz,at);
  var d = k[2].xyz*1.05*(1.0-at); var all = vec3f(0); var part = vec3f(0);
  for (var turn=0; turn<11; turn++) {
    all = vec3f(0); part = vec3f(0); var jx = vec3f(0); var jy = vec3f(0); var jz = vec3f(0);
    for (var i=0u; i<${wavelengths.length}u; i++) {
      let a = bands[i*2u]; let v = bands[i*2u+1u].rgb*exp(-dot(a.rgb,d)-a.w)*k[0].w;
      all += v; part += v*inBand(i,which); jx += v*a.x; jy += v*a.y; jz += v*a.z;
    }
    if (turn == 10) { break; }
    let e = max(all,vec3f(1e-30)); let miss = log(e)-goal*0.69314718;
    // Rows: how each layer's light answers to the three dyes.
    let r0 = -vec3f(jx.x,jy.x,jz.x)/e.x; let r1 = -vec3f(jx.y,jy.y,jz.y)/e.y; let r2 = -vec3f(jx.z,jy.z,jz.z)/e.z;
    let c0 = cross(r1,r2); let det = dot(r0,c0);
    d -= clamp((c0*miss.x+cross(r2,r0)*miss.y+cross(r0,r1)*miss.z)/det,vec3f(-.7),vec3f(.7));
    d = clamp(d,vec3f(-.6),k[2].xyz*1.6);
  }
  textureStore(dest,id,vec4f(max(vec3f(-24),log2(max(part,vec3f(1e-30))/max(all,vec3f(1e-30)))),k[3][which]));
}`
// The light on the layers after sheets which pass 'w' of the bands. With all of
// them open it is the light itself.
export const splitWGSL = (first) => /* wgsl */`
@group(0) @binding(${first}) var split: texture_3d<f32>;
@group(0) @binding(${first + 1}) var<uniform> span: array<vec4f,4>;
fn throughGels(light: vec4f, w: vec3f) -> vec4f {
  let at = (saturate((log2(max(light.rgb,vec3f(1e-20)))-span[0].xyz)/(span[1].xyz-span[0].xyz))*${splitSize - 1}.0+.5)/${splitSize}.0;
  var some = vec4f(0); var all = vec4f(0);
  for (var k=0; k<3; k++) {
    let s = textureSampleLevel(split,smp,vec3f(at.xy,(f32(k)+at.z)/3.0),0.0); let share = vec4f(exp2(s.rgb),s.a);
    some += share*w[k]; all += share;
  }
  return light*some/max(all,vec4f(1e-20));
}`

// A picture for the cel, as light: linear, and thinned out where it is clear.
// Clear film goes on around it, with a wider strip on top for the peg holes. The
// margins are shares of the longer side of the picture. blank: a clear cel.
export const margins = { side: .035, top: .095 }
export const around = (w, h) => { const l = Math.max(w, h), side = Math.round(l * margins.side), top = Math.round(l * margins.top); return { side, top, width: w + 2 * side, height: h + top + side } }
const layCode = /* wgsl */`
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
@group(0) @binding(2) var<uniform> inset: vec4f;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dest))) { return; }
  let p = vec2i(id.xy)-vec2i(inset.xy); var c = vec4f(0);
  if (all(p >= vec2i(0)) && all(p < vec2i(textureDimensions(source)))) { c = textureLoad(source,p,0); }
  textureStore(dest,id.xy,vec4f(c.rgb*c.a,c.a));
}`
// The negative of a picture, for prints in its own colours. What the paper makes
// of a density over clear film is much the same for all the colour papers here.
// This undoes it: 'dense' gives the density for a colour which the print shows
// as dark as 'dark', both log10. 'mask' keeps the bands apart, as the orange mask
// of a colour negative does, since each dye of the paper also takes some light
// of the other two. Both were fitted to six papers. Black is clear film.
export const dark = [0, .05, .15, .3, .5, .8, 1.2, 1.7, 2.4], dense = [1.6, 1.3, 1.2, 1.02, .93, .815, .68, .5, 0]
export const mask = [[1.028, -.063, .035], [-.156, 1.417, -.261], [-.023, -.295, 1.318]]
const thickest = 2.6
export function turned(rgb) {
  const d = fromSeen.map(r => -Math.log10(Math.max(10 ** -dark.at(-1), r.reduce((t, v, k) => t + v * rgb[k], 0))))
  return mask.map(r => {
    const x = r.reduce((t, v, k) => t + v * d[k], 0); let i = 1
    while (i < dark.length - 1 && x > dark[i]) i++
    return 10 ** -Math.min(thickest, Math.max(0, dense[i - 1] + (dense[i] - dense[i - 1]) * (x - dark[i - 1]) / (dark[i] - dark[i - 1])))
  })
}
const list = a => `array<f32,${a.length}>(${a.map(n).join(',')})`
const turnCode = gelWGSL + /* wgsl */`
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
const DARK = ${list(dark)}; const DENSE = ${list(dense)}; const MASK = ${matrix(mask)};
fn density(x: f32) -> f32 {
  var i = 1; while (i < ${dark.length - 1} && x > DARK[i]) { i++; }
  return clamp(DENSE[i-1]+(DENSE[i]-DENSE[i-1])*(x-DARK[i-1])/(DARK[i]-DARK[i-1]),0.0,${thickest});
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dest))) { return; }
  let c = textureLoad(source,id.xy,0); var w = vec3f(0);
  if (c.a > 0.0) {
    let x = MASK*(log(max(FROM_SEEN*(c.rgb/c.a),vec3f(pow(10.0,-${n(dark.at(-1))}))))/-2.302585);
    w = TO_SEEN*pow(vec3f(10),-vec3f(density(x.x),density(x.y),density(x.z)));
  }
  textureStore(dest,id.xy,vec4f(w*c.a,c.a));
}`
// Every cel has a texture of its own: the picture, and behind it the negative
// once that is asked for.
const sheet = (kit, width, height, layers, label) => kit.device.createTexture({ label, size: [width, height, layers], format: 'rgba16float', mipLevelCount: 1 + Math.floor(Math.log2(Math.max(width, height))),
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST })
export const turnable = cel => cel.depthOrArrayLayers < 2
export function turnPicture(kit, cel) {
  const { width, height } = cel, out = sheet(kit, width, height, 2, 'Picture and negative on the cel'), encoder = kit.device.createCommandEncoder()
  for (let i = 0; i < cel.mipLevelCount; i++) encoder.copyTextureToTexture({ texture: cel, mipLevel: i }, { texture: out, mipLevel: i }, [Math.max(1, width >> i), Math.max(1, height >> i), 1])
  kit.compute(encoder, 'Make a negative of the cel', turnCode, [kit.level(cel, 0), kit.level(out, 0, 1)], width, height)
  kit.buildMips(encoder, out, 1)
  kit.device.queue.submit([encoder.finish()])
  return out
}

// A shader cannot choose among textures by number, so it asks for each in turn.
// Every place where one is read makes the shader slower to compile.
export const celMany = 3
const each = f => [...Array(celMany).keys()].map(f).join('\n  ')
// turned: 0 for the picture, 1 for its negative, and between them while it changes.
const look = read => /* wgsl */`{
  var s = vec4f(0);
  for (var k=0; k<2; k++) {
    let share = select(1.0-turned,turned,k == 1); if (share <= 0.0) { continue; }
    ${each(i => `if (id == ${i}) { s += share*${read('celPicture' + i)}; }`)}
  }
  return s;
}`
export const celWGSL = first => /* wgsl */`
${each(i => `@group(0) @binding(${first + i}) var celPicture${i}: texture_2d_array<f32>;`)}
fn celSize(id: i32) -> vec2f {
  var s = vec2u(1); ${each(i => `if (id == ${i}) { s = textureDimensions(celPicture${i}); }`)}
  return vec2f(s);
}
fn celTexel(id: i32, smp: sampler, uv: vec2f, lod: f32, turned: f32) -> vec4f ${look(t => `textureSampleLevel(${t},smp,uv,k,lod)`)}
fn celFine(id: i32, smp: sampler, uv: vec2f, dx: vec2f, dy: vec2f, turned: f32) -> vec4f ${look(t => `textureSampleGrad(${t},smp,uv,k,dx,dy)`)}
`
export const blankCel = kit => sheet(kit, 1, 1, 1, 'Clear cel')
export function layPicture(kit, image) {
  const { width, height } = image, { device } = kit
  const source = device.createTexture({ size: [width, height], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
  device.queue.copyExternalImageToTexture({ source: image }, { texture: source, premultipliedAlpha: false }, [width, height])
  const all = around(width, height), from = kit.uniform([all.side, all.top, 0, 0])
  const cel = sheet(kit, all.width, all.height, 1, 'Picture on the cel')
  const encoder = device.createCommandEncoder()
  kit.compute(encoder, 'Lay a picture on the cel', layCode, [source, kit.level(cel, 0), from], all.width, all.height)
  kit.buildMips(encoder, cel)
  device.queue.submit([encoder.finish()])
  device.queue.onSubmittedWorkDone().then(() => { source.destroy(); from.destroy() })
  return cel
}
