// Grain, from the picture down to single particles. Lengths are micrometres.
//
// Film: every developed crystal leaves a cloud of dye. Their number in an area
// is random, which gives the published granularity (see film.js). A pixel of
// the negative already holds its share. What lies inside a pixel is drawn here
// by splitting that share at random, again and again, so nothing is counted
// twice. The pattern belongs to a place on the film. So the grain seen under
// the enlarger is the grain the paper gets, just as sharp as the lens had it.
//
// Paper: silver chloride crystals of the size and number coated on real paper.
// Those which develop colour the oil droplets around them. The droplets, and
// the silver grains of black-and-white paper, are the end of the line. They
// have an edge.
import { cloudSigma, headTransmission, paperExposure, silverGrain } from './film.js'
import { paperMM } from './optics.js'

const L = [0, 1, 2]
export const levels = 17, levelStep = .15 // of print density in the table below
export { cloudSigma }
export const silverSigma = .8 // of a clump of silver in the film
export const paper = {
  // Lattices as [cells, µm]. One crystal in each cell, anywhere inside it.
  // Yellow: 0.6 µm cubes, 30 mg silver per square foot. The others: 0.38 µm
  // cubes, 17 mg. Both are examples from colour paper patents.
  crystals: [[9, 10], [9, 10], [3, 5]],
  cloud: .42,    // deviation of the dye around a crystal, in cells
  droplet: .1,   // mean radius of a droplet of coupler
  dye: .75,      // absorption through the middle of a full droplet, base e
  silver: .3,    // mean radius of a developed grain, black-and-white
  most: 2.65,    // absorption of one pass at the maximum density, base e
}
const chord = a => a < 1e-3 ? a * 2 / 3 : 1 - 2 * (1 - (1 + a) * Math.exp(-a)) / (a * a)
export const dropletArea = Math.PI * paper.droplet ** 2 * 1.03 * chord(paper.dye)
export const silverArea = Math.PI * paper.silver ** 2 * 1.03 * (1 + .5 * (.22 ** 2 + .14 ** 2)) * .97
export const crystalsPerArea = paper.crystals.map(([n, um]) => (n / um) ** 2)

// Mean light passing a layer in which a share p of the crystals developed.
// strength: absorption in the middle of one cloud.
const middle = n => Array.from({ length: n }, (_, i) => (i + .5) / n)
const spots = middle(5).flatMap(y => middle(5).map(x => [x, y])), places = middle(6).flatMap(y => middle(6).map(x => [x, y]))
const near = [-2, -1, 0, 1, 2].flatMap(y => [-2, -1, 0, 1, 2].map(x => [x, y]))
export function layerAbsorption(p, strength) {
  let light = 0
  for (const [x, y] of spots) {
    let through = 1
    for (const [i, j] of near) {
      let t = 0
      for (const [a, b] of places) t += Math.exp(-strength * Math.exp(-.5 * ((i + a - x) ** 2 + (j + b - y) ** 2) / paper.cloud ** 2))
      through *= 1 - p * (1 - t / places.length)
    }
    light += through / spots.length
  }
  return -Math.log(light)
}
function search(f, low, high) {
  for (let i = 0; i < 40; i++) { const m = (low + high) / 2; if (f(m) < 0) low = m; else high = m }
  return (low + high) / 2
}
export const cloudStrength = search(v => layerAbsorption(1, v) - paper.most, .5, 40)
// Share of crystals for an absorption, and the absorption of weaker bands.
const share = Array.from({ length: 17 }, (_, i) => i ? search(p => layerAbsorption(p, cloudStrength) - paper.most * i / 16, 0, 1) : 0)
const weaker = m => chord(paper.dye * m) / chord(paper.dye)
const side = Array.from({ length: 9 }, (_, i) => [0, 1 / 16, 1 / 4, 9 / 16, 1].map(m => i && m ? layerAbsorption(i / 8, cloudStrength * weaker(m)) : 0))
// Light a single cloud takes away, as an area.
export const cloudArea = crystalsPerArea.map(n => layerAbsorption(.01, cloudStrength) / .01 / n)

// ---- What one kind of film leaves on one kind of paper ----------------------
const crossing = (xs, v) => {
  const up = xs.at(-1) > xs[0], n = xs.length - 1
  for (let i = 0; i < n; i++) {
    const a = xs[i], b = xs[i + 1]
    if (up ? a <= v && b > v : a > v && b <= v) return i + (v - a) / (b - a)
  }
  return (up ? v < xs[0] : v > xs[0]) ? 0 : n
}
const at = (list, t) => { const i = Math.min(list.length - 2, Math.floor(t)), f = t - i; return list[i].map((v, k) => v * (1 - f) + list[i + 1][k] * f) }
// Change of the print's R, G, B density for noise in each film layer, times
// that noise, for a grey of every density. For 1 µm² of film.
export function printNoise({ film, paper: sheet, pack, gain }, { color, grade }, strength = 1) {
  const ramp = []
  if (color) {
    const head = headTransmission(pack)
    const print = d => sheet.view(sheet.develop(paperExposure(film, sheet, d, head).map(v => Math.log10(v * gain)))).map(v => -Math.log10(Math.max(1e-4, v)))
    for (let i = 0; i <= 96; i++) {
      const t = i / 96, h = film.range[0] + t * (film.range[1] - film.range[0]), k = Math.min(film.size - 1, Math.round(t * (film.size - 1)))
      const d = film.couple([h, h, h]), e = .02
      ramp.push({ density: print(d), noise: L.map(c => {
        const a = print(d.map((v, j) => j === c ? v + e : v)), b = print(d.map((v, j) => j === c ? v - e : v))
        return a.map((v, j) => (v - b[j]) / (2 * e) * film.curves[k * 12 + 8 + c])
      }) })
    }
  } else {
    const silver = h => 2.35 / (1 + Math.exp(-1.12 * (h - .62))), grey = silver(0)
    const print = s => -Math.log10(.008 + .94 / (1 + 4.34 * 10 ** (-(s - grey) * (1.7 + .6 * grade))))
    for (let i = 0; i <= 96; i++) {
      const s = silver(-4 + i / 12), v = (print(s + .02) - print(s - .02)) / .04 * silverGrain * Math.sqrt(s)
      ramp.push({ density: Array(3).fill(print(s)), noise: [[v, v, v], [0, 0, 0], [0, 0, 0]] })
    }
  }
  return L.flatMap(c => {
    const xs = ramp.map(r => r.density[c]), rows = ramp.map(r => r.noise[c])
    return Array.from({ length: levels }, (_, i) => at(rows, crossing(xs, i * levelStep)).map(v => Number((v * strength).toFixed(4))))
  })
}
// How much each dye of the paper darkens R, G and B, next to its main band.
export function dyeBands(sheet, color) {
  if (!color) return [[1, 1, 1], [0, 0, 0], [0, 0, 0]]
  const see = d => sheet.view(d).map(v => -Math.log10(Math.max(1e-4, v)))
  return L.map(c => {
    const a = see(L.map(k => k === c ? .85 : .75)), b = see(L.map(k => k === c ? .65 : .75)), d = a.map((v, k) => Math.max(0, v - b[k]))
    return d.map(v => Number(Math.min(1, v / d[c]).toFixed(3)))
  })
}
// Where on the film the light of an exposure came from, noted for a coarse grid
// of points over the sheet. at(u, v) gives x, y and spread² in µm on the film,
// and how strong the light was.
export const mapWidth = 9, mapHeight = 7, mapLayers = 4
const grid = Array.from({ length: mapWidth * mapHeight }, (_, i) => [i % mapWidth / (mapWidth - 1), Math.floor(i / mapWidth) / (mapHeight - 1)])
export const newTrace = seed => ({ seed, sums: grid.map(() => [0, 0, 0, 0, 0, 0]) })
export function trace(t, seconds, at) {
  grid.forEach(([u, v], i) => {
    const [x, y, spread, light] = at(u, v), w = light * seconds
    ;[w, w * x, w * y, w * x * x, w * y * y, w * spread].forEach((n, k) => { t.sums[i][k] += n })
  })
}
// micron: size of a pixel of the negative. pitch: of the print. Both in µm.
export function grainOf(traces, { micron, pitch, table, dyes, color, seed = 0 }) {
  const total = grid.map((_, i) => traces.reduce((t, l) => t + l.sums[i][0], 0) || 1), light = l => l.sums.reduce((t, s) => t + s[0], 0)
  const short = v => Number(v.toFixed(3))
  const layers = traces.filter(light).sort((a, b) => light(b) - light(a)).slice(0, mapLayers).map(l => ({ seed: l.seed, map: l.sums.map(([w, x, y, xx, yy, s], i) => {
    w ||= 1e-9
    // Whatever moved during the exposure is as good as blurred.
    const moved = Math.max(0, xx / w - (x / w) ** 2) + Math.max(0, yy / w - (y / w) ** 2)
    return [short(x / w), short(y / w), short(Math.sqrt(s / w + moved / 2)), short(w / total[i])]
  }) }))
  return { micron, pitch, color: Number(!!color), seed, dyes, table, layers }
}
export const grainFloats = 4 * (4 + levels * 3 + 1 + mapLayers * grid.length)
export function packGrain(g) {
  const f = new Float32Array(grainFloats)
  f.set([g.micron, g.layers.length, g.pitch, g.color, ...g.dyes.flatMap((d, i) => [...d, i ? 0 : g.seed]), ...g.table.flatMap(r => [...r, 0]),
    ...Array.from({ length: mapLayers }, (_, i) => g.layers[i]?.seed ?? 0), ...g.layers.flatMap(l => l.map.flat())])
  return f
}
// Prints made before all this was noted get the grain of a common negative.
export function usualGrain({ width = 4096, height = 2731, color = true } = {}) {
  const film = 56000, bow = i => -1.35 * Math.sqrt(Math.max(0, i * levelStep * (2.3 - i * levelStep))) / 1.15
  return { micron: film / Math.max(width, height), pitch: paperMM * 1000 / width, color: Number(!!color), seed: 1,
    dyes: color ? [[1, .16, .02], [.01, 1, .1], [0, .08, 1]] : [[1, 1, 1], [0, 0, 0], [0, 0, 0]],
    table: L.flatMap(c => Array.from({ length: levels }, (_, i) => L.map(k => color ? k === c ? bow(i) : 0 : c ? 0 : bow(i)))),
    layers: [{ seed: 1, map: grid.map(([u, v]) => [u * film, v * film * height / width, 4, 1]) }] }
}

const list = a => a.map(v => v.toFixed(5)).join(',')
// The shader which includes this provides grainAt(i), the packed vectors above.
export const grainWGSL = /* wgsl */`
var<private> SHARE: array<f32,17> = array<f32,17>(${list(share)});
var<private> SIDE: array<f32,45> = array<f32,45>(${list(side.flat())});
const CLOUD_AREA = vec3f(${list(cloudArea)});
// A place on the paper. Single floats are too coarse for the last steps.
struct Place { whole: vec2i, part: vec2f }
fn speck(q: vec2i, layer: u32) -> vec4f {
  var v = vec4u(vec2u(q+vec2i(1048576)),layer,0x9e3779b9u)*1664525u+1013904223u;
  v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z; v ^= v>>vec4u(16u);
  v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z;
  return vec4f(v>>vec4u(8u))/16777216.0;
}
fn bells(q: vec2i, layer: u32) -> vec4f {
  let u = speck(q,layer); let r = sqrt(-2.0*log(u.xz+vec2f(3e-8))); let a = 6.2831853*u.yw;
  return vec4f(r.x*cos(a.x),r.x*sin(a.x),r.y*cos(a.y),r.y*sin(a.y));
}
fn normalSum(x: vec2f) -> vec2f { return .5+.5*sign(x)*sqrt(1.0-exp(-.6366198*x*x)); }
// White noise of 1 per µm², less its mean over each cell of 'pitch', seen
// through a blur of 'sigma'. Each step splits a cell in four.
fn finer(at: vec2f, pitch: f32, sigma: f32, seed: u32) -> vec3f {
  var total = vec3f(0); var size = pitch; let reach = 2.5*sigma;
  for (var level=0u; level<12u; level++) {
    let h = size*.5; if (h < .7*sigma) { break; }
    let low = vec2i(floor((at-reach)/size)); let high = vec2i(floor((at+reach)/size));
    for (var j=low.y; j<=high.y; j++) { for (var i=low.x; i<=high.x; i++) {
      let q = at-(vec2f(f32(i),f32(j))+.5)*size;
      let m = normalSum(q/sigma); let a = normalSum((q+h)/sigma)-m; let b = m-normalSum((q-h)/sigma);
      let box = a+b; let odd = a-b; let w = vec3f(odd.x*box.y,box.x*odd.y,odd.x*odd.y)*(.5/h);
      let c = vec2i(i,j); let s = seed+level*8u;
      let u = bells(c,s); let v = bells(c,s+1u); let t = bells(c,s+2u);
      total += vec3f(dot(w,u.xyz),dot(w,vec3f(u.w,v.xy)),dot(w,vec3f(v.zw,t.x)));
    }}
    size = h;
  }
  return total;
}
struct Cell { index: vec2i, part: vec2f }
fn lattice(q: Place, cells: i32, um: i32) -> Cell {
  let far = q.whole+vec2i(um*65536); let block = far/um;
  let u = (vec2f(far-block*um)+q.part)*f32(cells)/f32(um); let i = floor(u);
  return Cell((block-65536)*cells+vec2i(i),u-i);
}
fn shareOf(l: f32) -> f32 { let t = clamp(l/${paper.most}*16.0,0.0,15.999); let i = u32(t); return mix(SHARE[i],SHARE[i+1u],fract(t)); }
fn sideOf(p: f32, m: f32) -> f32 {
  let a = clamp(p*8.0,0.0,7.999); let b = min(3.0,floor(sqrt(saturate(m))*4.0)); let i = u32(a)*5u+u32(b);
  let t = (m*16.0-b*b)/(2.0*b+1.0); return mix(mix(SIDE[i],SIDE[i+1u],t),mix(SIDE[i+5u],SIDE[i+6u],t),fract(a));
}
fn chord(a: f32) -> f32 { return select(1.0-2.0*(1.0-(1.0+a)*exp(-a))/max(1e-9,a*a),a*.6667-.25*a*a,a < .02); }
fn poisson(mean: f32, u: f32) -> i32 {
  var p = exp(-mean); var sum = p; var n = 0;
  loop { if (u <= sum || n >= 40) { break; } n++; p *= mean/f32(n); sum += p; }
  return n;
}
// Absorption of one dye layer at a place, base e: as clouds, and as droplets.
fn dyeLayer(q: Place, c: u32, p: f32, foot: f32, seed: u32) -> vec2f {
  let n = select(9,3,c == 2u); let um = select(10,5,c == 2u); let cell = lattice(q,n,um);
  var spots: array<vec2f,25>; var count = 0;
  for (var j=-2; j<=2; j++) { for (var i=-2; i<=2; i++) {
    let r = speck(cell.index+vec2i(i,j),seed+c);
    if (r.z < p) { spots[count] = vec2f(f32(i),f32(j))+r.xy-cell.part; count++; }
  }}
  let tight = -.5/${(paper.cloud ** 2).toFixed(5)}; var smooth_ = 0.0;
  for (var i=0; i<count; i++) { smooth_ += exp(tight*dot(spots[i],spots[i])); }
  smooth_ *= ${cloudStrength.toFixed(5)};
  let show = 1.0-smoothstep(.05,.13,foot); if (show <= 0.0) { return vec2f(smooth_,0); }
  // Droplets of coupler, five cells to the micrometre. Each is a small sphere.
  let grid = lattice(q,5,1); let perCell = .04/${dropletArea.toFixed(6)}; let scale = f32(n)/f32(um); var sharp = 0.0;
  for (var j=-1; j<=1; j++) { for (var i=-1; i<=1; i++) {
    let o = vec2f(f32(i),f32(j)); let middle = (o+.5-grid.part)*.2*scale; var dose = 0.0;
    for (var k=0; k<count; k++) { let d = spots[k]-middle; dose += exp(tight*dot(d,d)); }
    let number = poisson(dose*${cloudStrength.toFixed(5)}*perCell,speck(grid.index+vec2i(i,j),seed+c+16u).x);
    for (var k=0; k<number; k++) {
      let r = speck(grid.index+vec2i(i,j),seed+c+32u+u32(k)*8u); let d = (o+r.xy-grid.part)*.2;
      let size = ${paper.droplet}*(.7+.6*r.z); let t = 1.0-dot(d,d)/(size*size);
      if (t > 0.0) { sharp += ${paper.dye}*sqrt(t); }
    }
  }}
  return vec2f(smooth_*(1.0-show),sharp*show);
}
// Light passing the silver grains of black-and-white paper, and their edges.
fn silverLayer(q: Place, l: f32, foot: f32, seed: u32) -> f32 {
  let grid = lattice(q,5,3); let mean = l/${silverArea.toFixed(5)}*.36; var light = 1.0;
  for (var j=-1; j<=1; j++) { for (var i=-1; i<=1; i++) {
    let c = grid.index+vec2i(i,j); let number = poisson(mean,speck(c,seed+48u).x);
    for (var k=0; k<number; k++) {
      let r = speck(c,seed+50u+u32(k)*8u); let d = (vec2f(f32(i),f32(j))+r.xy-grid.part)*.6;
      let far = length(d); if (far > .56) { continue; }
      let a = atan2(d.y,d.x); let turn = fract(r.w*vec2f(1.0,257.0))*6.2831853;
      let edge = ${paper.silver}*(.7+.6*r.z)*(1.0+.22*sin(2.0*a+turn.x)+.14*sin(3.0*a+turn.y));
      light *= 1.0-.97*smoothstep(.6*foot+.004,-.6*foot-.004,far-edge);
    }
  }}
  return light;
}
// Noise of the film under a place of the print, through the lens. n: exposure.
fn filmGrain(uv: vec2f, n: u32, foot: f32) -> vec3f {
  let p = clamp(uv,vec2f(0),vec2f(1))*vec2f(${mapWidth - 1}.0,${mapHeight - 1}.0); let i = min(vec2u(p),vec2u(${mapWidth - 2}u,${mapHeight - 2}u)); let f = p-vec2f(i);
  let k = ${5 + levels * 3}u+n*${mapWidth * mapHeight}u+i.y*${mapWidth}u+i.x;
  let a = grainAt(k); let b = grainAt(k+1u); let c = grainAt(k+${mapWidth}u);
  let m = mix(mix(a,b,f.x),mix(c,grainAt(k+${mapWidth + 1}u),f.x),f.y);
  let small = distance(a.xy,b.xy)/${paperMM * 1000 / (mapWidth - 1)}.0*foot; let pixel = grainAt(0u).x;
  if (small > pixel*1.6) { return vec3f(0); }
  return finer(m.xy,pixel,sqrt(m.z*m.z+.2*small*small),u32(grainAt(${4 + levels * 3}u)[n])*4096u+1u)*m.w;
}
// print: colour of the picture here, 0 to 1. foot: size of a screen pixel, µm.
fn magnified(print: vec3f, uv: vec2f, q: Place, foot: f32) -> vec3f {
  let info = grainAt(0u); if (foot > max(info.z,1.0)*2.5) { return print; }
  let at = vec2f(q.whole)+q.part; let seed = (u32(grainAt(1u).w)+1024u)*4096u; let pitch = info.z;
  var d = -log(clamp(print,vec3f(.0005),vec3f(1)))/2.302585; var film = vec3f(0); var change = vec3f(0);
  for (var n=0u; n<u32(info.y); n++) { film += filmGrain(uv,n,foot); }
  for (var c=0u; c<3u; c++) {
    let t = clamp(d[c]/${levelStep},0.0,${levels - 1}.0-.001); let i = 4u+c*${levels}u+u32(t);
    change += mix(grainAt(i).rgb,grainAt(i+1u).rgb,fract(t))*film[c];
  }
  d = max(vec3f(0),d+change);
  // Light spreads in the white base before it returns. So the way in passes
  // the average of the dyes, and only the way out the ones right here.
  let l = d*1.1512925; let once = exp(-l);
  // Uneven dye lets more light through than the same dye spread evenly.
  let power = max(0.0,.3930/(foot*foot)-1.0/(pitch*pitch));
  let close = 1.0-smoothstep(select(.35,1.2,info.w > .5),select(.7,2.5,info.w > .5),foot); var here = vec3f(0); var soft = once;
  if (info.w < .5) {
    if (close < 1.0) { let a = l.g*${silverArea.toFixed(5)}; soft = once*exp(finer(at,pitch,.45*foot,seed+257u).x*sqrt(a)-.5*a*power); }
    if (close > 0.0) {
      for (var k=0; k<4; k++) {
        let o = (vec2f(f32(k&1),f32(k>>1))-.5)*foot*.5; here += silverLayer(moved(q,o),l.g,foot*.5,seed+512u)*vec3f(.25);
      }
      here *= once/max(1e-6,once.g);
    }
    return clamp(once*mix(soft,here,close),vec3f(0),vec3f(1));
  }
  let dyes = array<vec3f,3>(grainAt(1u).rgb,grainAt(2u).rgb,grainAt(3u).rgb);
  // How much of each dye gives this colour, with their side absorptions.
  var p = vec3f(0); var given = vec3f(0);
  for (var n=0; n<4; n++) {
    given = vec3f(0); var other = vec3f(0);
    for (var c=0u; c<3u; c++) { for (var k=0u; k<3u; k++) { let s = sideOf(p[c],dyes[c][k]); given[k] += s; if (k != c) { other[k] += s; } } }
    if (n < 3) { for (var c=0u; c<3u; c++) { p[c] = shareOf(max(0.0,l[c]-other[c])); } }
  }
  let rest = exp(given-l);
  if (close < 1.0) {
    let g = finer(at,pitch,.45*foot,seed+257u); var x = vec3f(0);
    for (var c=0u; c<3u; c++) { let a = sideOf(p[c],1.0)*CLOUD_AREA[c]*(1.0-p[c]); x -= dyes[c]*(g[c]*sqrt(a)+.5*dyes[c]*a*power); }
    soft = once*exp(x);
  }
  if (close > 0.0) {
    let samples = select(1,4,foot > .3);
    for (var k=0; k<samples; k++) {
      let o = select(vec2f(0),(vec2f(f32(k&1),f32(k>>1))-.5)*foot*.5,samples > 1); var x = vec3f(0);
      for (var c=0u; c<3u; c++) {
        let layer = dyeLayer(moved(q,o),c,p[c],foot,seed+1024u);
        for (var b=0u; b<3u; b++) { x[b] += layer.x*chord(${paper.dye}*dyes[c][b])/chord(${paper.dye})+layer.y*dyes[c][b]; }
      }
      here += exp(-x)/f32(samples);
    }
    here *= rest;
  }
  return clamp(once*mix(soft,here,close),vec3f(0),vec3f(1));
}
fn moved(q: Place, o: vec2f) -> Place { let p = q.part+o; let w = floor(p); return Place(q.whole+vec2i(w),p-w); }
`
