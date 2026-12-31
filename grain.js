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
export const silverBase = .0232 // density of black-and-white paper without any silver
export const silverSigma = .8 // of a clump of silver in the film
export const paper = {
  // Lattices as [cells, µm]. One crystal in each cell, anywhere inside it.
  // Yellow: 0.6 µm cubes, 30 mg silver per square foot. The others: 0.38 µm
  // cubes, 17 mg. Both are examples from colour paper patents.
  crystals: [[9, 10], [9, 10], [3, 5]],
  // A cloud is 1.25 to 4 µm across on Kodak papers, the yellow ones larger, and
  // has been round with a hard edge since the 1980s: Weaver and Long, Chromogenic
  // Characterization, 2009. Around a crystal the developer runs out with the
  // distance, but the coupler can only be used up. That gives the edge.
  cloud: .42,    // deviation of the developer around a crystal, in cells
  dose: 3.2,     // how far it could use up the coupler in the middle
  droplet: .1,   // mean radius of a droplet of coupler
  dye: .75,      // absorption through the middle of a full droplet, base e
  silver: .3,    // mean radius of a developed grain, black-and-white
  // How far the surface rises over a fully dyed place, µm, from cyan on top to
  // yellow at the bottom. A droplet takes up the rest of the developer as it
  // turns to dye. That is about a tenth of nearly 1 µm of oil in a layer, and
  // the gelatin above evens it out. And over a grain of silver.
  rise: [.04, .025, .012], bump: .025,
  most: 2.65,    // absorption of one pass at the maximum density, base e
}
const chord = a => a < 1e-3 ? a * 2 / 3 : 1 - 2 * (1 - (1 + a) * Math.exp(-a)) / (a * a)
export const dropletArea = Math.PI * paper.droplet ** 2 * 1.03 * chord(paper.dye)
export const silverArea = Math.PI * paper.silver ** 2 * 1.03 * (1 + .5 * (.22 ** 2 + .14 ** 2)) * .97
export const crystalsPerArea = paper.crystals.map(([n, um]) => (n / um) ** 2)

// Mean absorption of a layer in which a share p of the crystals developed.
// most: absorption where all coupler is used up. blur: of a layer out of focus,
// in cells. Counted over places at random, always the same ones.
const spotsTried = 1200, around = 25
const tried = blur => {
  let seed = 7
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647, w = paper.cloud ** 2 / (paper.cloud ** 2 + blur * blur)
  return Array.from({ length: spotsTried }, () => {
    const x = random(), y = random()
    return Array.from({ length: around }, (_, i) => {
      const d = (i % 5 - 2 + random() - x) ** 2 + (Math.floor(i / 5) - 2 + random() - y) ** 2
      return [random(), paper.dose * (.65 + .7 * random()) * w * Math.exp(-.5 * d * w / paper.cloud ** 2) * Math.max(0, 1 - (d / 2.25) ** 4)]
    }).filter(v => v[1] > 1e-4)
  })
}
const inFocus = tried(0)
const used = (p, places = inFocus) => places.map(l => 1 - Math.exp(-l.reduce((t, [r, dose]) => r < p ? t + dose : t, 0)))
const absorbed = (used, most) => -Math.log(used.reduce((t, v) => t + Math.exp(-most * v), 0) / used.length)
export const layerAbsorption = (p, most) => absorbed(used(p), most)
function search(f, low, high) {
  for (let i = 0; i < 30; i++) { const m = (low + high) / 2; if (f(m) < 0) low = m; else high = m }
  return (low + high) / 2
}
const all = used(1)
export const cloudStrength = search(v => absorbed(all, v) - paper.most, .5, 40)
// Share of crystals for an absorption, and the absorption of weaker bands.
const share = Array.from({ length: 17 }, (_, i) => i === 16 ? 1 : i ? search(p => layerAbsorption(p, cloudStrength) - paper.most * i / 16, 0, 1) : 0)
const weaker = m => chord(paper.dye * m) / chord(paper.dye)
const side = Array.from({ length: 9 }, (_, i) => { const u = i && used(i / 8); return [0, 1 / 16, 1 / 4, 9 / 16, 1].map(m => i && m ? absorbed(u, cloudStrength * weaker(m)) : 0) })
// Light a single cloud takes away, as an area.
export const cloudArea = crystalsPerArea.map(n => layerAbsorption(.04, cloudStrength) / .04 / n)
// A layer out of focus is more even, and would stop more light. How much
// weaker it is drawn, so that the mean stays: rows by blur, columns by share.
export const blurs = [0, .35, .7], blurShares = [.05, .2, .4, .7, 1]
const thinner = blurs.flatMap(b => { const places = b ? tried(b) : inFocus; return blurShares.map(p => {
  const u = used(p, places), goal = layerAbsorption(p, cloudStrength)
  return b ? search(v => absorbed(u, cloudStrength * v) - goal, .2, 1.2) : 1
}) })
// Oil in a layer: droplets for each µm², whether they took colour or not.
export const dropletsPerArea = cloudStrength / dropletArea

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
export function grainOf(traces, { micron, pitch, table, dyes, cube, cloud, color, seed = 0 }) {
  const total = grid.map((_, i) => traces.reduce((t, l) => t + l.sums[i][0], 0) || 1), light = l => l.sums.reduce((t, s) => t + s[0], 0)
  const short = v => Number(v.toFixed(3))
  const layers = traces.filter(light).sort((a, b) => light(b) - light(a)).slice(0, mapLayers).map(l => ({ seed: l.seed, map: l.sums.map(([w, x, y, xx, yy, s], i) => {
    w ||= 1e-9
    // Whatever moved during the exposure is as good as blurred.
    const moved = Math.max(0, xx / w - (x / w) ** 2) + Math.max(0, yy / w - (y / w) ** 2)
    return [short(x / w), short(y / w), short(Math.sqrt(s / w + moved / 2)), short(w / total[i])]
  }) }))
  return { micron, pitch, color: Number(!!color), seed, dyes, cube, cloud, table, layers }
}
// Film: single clouds are about 2.6 µm across after C-41 (US 6,696,230 B2, mean
// of 500), and gather in clusters about 15 µm across. Two kinds stand for them:
// how large next to cloudSigma, and how much of the noise. The share is chosen.
// The squares of the shares add up to one.
export const cloudMix = [[.3, .35], [1.12, .937]]
// What the dyes of a paper look like, seen through all wavelengths: −ln of the
// linear R, G and B for amounts of cyan, magenta and yellow. An amount is the
// absorption in the main band of the dye, base e.
export const cubeSide = 6, cubeMost = 12
const node = i => cubeMost * (i / (cubeSide - 1)) ** 2
const cube = f => Array.from({ length: cubeSide ** 3 }, (_, i) => f([Math.floor(i / cubeSide ** 2), Math.floor(i / cubeSide) % cubeSide, i % cubeSide].map(node)).map(v => Number(v.toFixed(4))))
// For prints made before the cube was kept: about the white their papers had.
const plainCube = dyes => cube(a => L.map(k => a.reduce((t, v, c) => t + v * dyes[c][k], [.06, .06, .046][k])))
export function dyeCube(sheet, color) {
  if (!color) return undefined
  const see = d => sheet.view(d), main = L.map(c => -Math.log(see(L.map(k => k === c ? .85 : .75))[c] / see(L.map(k => k === c ? .65 : .75))[c]) / .2)
  return cube(a => {
    // Colours outside the display gamut move toward their grey, as in the print.
    const rgb = see(a.map((v, c) => v / main[c])), y = rgb[0] * .2126729 + rgb[1] * .7151522 + rgb[2] * .072175, low = Math.min(...rgb)
    const fit = low < 0 ? y / (y - low) : 1
    return rgb.map(v => -Math.log(Math.max(2e-4, y + (v - y) * fit)))
  })
}
const cubeAt = 4 + levels * 3 + 1 + mapLayers * grid.length
export const grainFloats = 4 * (cubeAt + cubeSide ** 3)
export function packGrain(g) {
  const f = new Float32Array(grainFloats)
  f.set([g.micron, g.layers.length, g.pitch, g.color, ...g.dyes.flatMap((d, i) => [...d, [g.seed, g.cloud ?? 0, 0][i]]), ...g.table.flatMap(r => [...r, 0]),
    ...Array.from({ length: mapLayers }, (_, i) => g.layers[i]?.seed ?? 0), ...g.layers.flatMap(l => l.map.flat())])
  f.set((g.cube ?? plainCube(g.dyes)).flatMap(v => [...v, 0]), cubeAt * 4)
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
const THIN = array<f32,${thinner.length}>(${list(thinner)});
fn thinner(blur: f32, p: f32) -> f32 {
  if (blur <= 0.0) { return 1.0; }
  let b = min(blur/.35,1.999); let i = u32(b); let steps = array<f32,5>(${list(blurShares)}); var k = 0u;
  loop { if (k >= 3u || p < steps[k+1u]) { break; } k++; }
  let f = saturate((p-steps[k])/(steps[k+1u]-steps[k])); let r = i*5u+k;
  return mix(mix(THIN[r],THIN[r+1u],f),mix(THIN[r+5u],THIN[r+6u],f),b-f32(i));
}
const CLOUD2 = ${(paper.cloud ** 2).toFixed(5)};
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
// What a pixel of the film cannot hold: noise as fine as sigma, less the same
// noise as coarse as the pixels show it. So the pixels leave no lattice in it.
// Both are blurs of one noise, as in finer(), taken in one go.
fn within(at: vec2f, pitch: f32, sigma: f32, seed: u32) -> vec3f {
  let rough = sqrt(sigma*sigma+.18*pitch*pitch); var total = vec3f(0); var size = pitch*2.0;
  for (var level=0u; level<12u; level++) {
    let h = size*.5; if (h < .7*sigma) { break; }
    let both = h >= .7*rough; let reach = 2.3*select(sigma,rough,both);
    let low = vec2i(floor((at-reach)/size)); let high = vec2i(floor((at+reach)/size));
    for (var j=low.y; j<=high.y; j++) { for (var i=low.x; i<=high.x; i++) {
      let q = at-(vec2f(f32(i),f32(j))+.5)*size;
      var m = normalSum(q/sigma); var a = normalSum((q+h)/sigma)-m; var b = m-normalSum((q-h)/sigma);
      var box = a+b; var odd = a-b; var w = vec3f(odd.x*box.y,box.x*odd.y,odd.x*odd.y);
      if (both) {
        m = normalSum(q/rough); a = normalSum((q+h)/rough)-m; b = m-normalSum((q-h)/rough);
        box = a+b; odd = a-b; w -= vec3f(odd.x*box.y,box.x*odd.y,odd.x*odd.y);
      }
      w *= .5/h; if (dot(w,w) < 1e-9/(h*h)) { continue; }
      let c = vec2i(i,j); let s = seed+level*8u; let u = bells(c,s); let v = bells(c,s+1u); let t = bells(c,s+2u);
      total += vec3f(dot(w,u.xyz),dot(w,vec3f(u.w,v.xy)),dot(w,vec3f(v.zw,t.x)));
    }}
    size = h;
  }
  return total;
}
// The same for clouds of several sizes. rest: whatever else softens them, as a
// square. Prints from before this was noted have clouds of one size.
fn clouds(at: vec2f, pitch: f32, cloud: f32, rest: f32, seed: u32) -> vec3f {
  if (cloud <= 0.0) { return finer(at,pitch,sqrt(rest),seed); }
  return ${cloudMix.map(([size, share], i) => `${share.toFixed(3)}*within(at,pitch,sqrt(rest+cloud*cloud*${(size * size).toFixed(3)}),seed+${i * 2048}u)`).join('+')};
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
// Slopes which the grain gives the surface, x and y. Left here by magnified().
var<private> BUMPS: vec2f;
// Absorption of one dye layer at a place, base e: as clouds, and as droplets.
// blur: how fast things soften with their depth in the layer, µm. off: how much
// the whole layer is out of focus, µm. Then no droplets can be told apart.
fn dyeLayer(q: Place, c: u32, p: f32, foot: f32, blur: f32, off: f32, seed: u32) -> vec2f {
  let n = select(9,3,c == 2u); let um = select(10,5,c == 2u); let cell = lattice(q,n,um); let scale = f32(n)/f32(um);
  var spots: array<vec4f,16>; var count = 0; var total = 0.0; var lean = vec2f(0);
  // Nothing reaches further than one and a half cells: sixteen of them do.
  let first = select(vec2i(-2),vec2i(-1),cell.part > vec2f(.5));
  for (var j=first.y; j<first.y+4; j++) { for (var i=first.x; i<first.x+4; i++) {
    let r = speck(cell.index+vec2i(i,j),seed+c);
    // Some crystals develop only in part. It also keeps clouds whole where the
    // density changes across them. Fewer do near white and near black: white
    // paper has no dye, so not a single cloud.
    let part = saturate((p-r.z)/max(1e-7,min(.08333,2.0*min(p,1.0-p)))+.5);
    if (part > 0.0) {
      let z = (r.w-.5)*blur*scale; let o = off*scale; let w = CLOUD2/(CLOUD2+z*z+o*o);
      // Crystals are not all alike, and neither are their clouds.
      let s = vec4f(vec2f(f32(i),f32(j))+r.xy-cell.part,w,${paper.dose.toFixed(2)}*(.65+.7*fract(r.w*61.0))*w*part);
      let d = dot(s.xy,s.xy); let near = d*.44444;
      spots[count] = s; count++; if (near < 1.0) { let e = s.w*exp(-.5*d*w/CLOUD2)*(1.0-near*near*near*near); total += e; lean += s.xy*(e*w/CLOUD2); }
    }
  }}
  if (count == 0) { return vec2f(0); }
  BUMPS += lean*(exp(-total)*scale*array<f32,3>(${paper.rise.join(',')})[c]);
  let smooth_ = ${cloudStrength.toFixed(5)}*thinner(off*scale,p)*(1.0-exp(-total));
  let show = 1.0-smoothstep(.05,.13,foot); if (show <= 0.0 || off > 0.0) { return vec2f(smooth_,0); }
  // Droplets of oil with coupler, five cells to the micrometre. They lie all
  // over the layer, and take colour as far as the developer reached them.
  let grid = lattice(q,5,1); var sharp = 0.0;
  for (var j=-1; j<=1; j++) { for (var i=-1; i<=1; i++) {
    let o = vec2f(f32(i),f32(j)); let middle = (o+.5-grid.part)*.2*scale; var dose = 0.0;
    for (var k=0; k<count; k++) { let s = spots[k]; let d = s.xy-middle; dose += s.w*exp(-.5*dot(d,d)*s.z/CLOUD2); }
    let part = 1.0-exp(-dose); if (part < .01) { continue; }
    let number = poisson(${(dropletsPerArea * .04).toFixed(4)},speck(grid.index+vec2i(i,j),seed+c+16u).x);
    for (var k=0; k<number; k++) {
      let r = speck(grid.index+vec2i(i,j),seed+c+32u+u32(k)*8u); let d = (o+r.xy-grid.part)*.2;
      // The deeper ones are softer.
      let size = ${paper.droplet}*(.7+.6*r.z); let wide = 1.0+.7*r.w*r.w; let t = 1.0-dot(d,d)/(size*size*wide*wide);
      if (t > 0.0) { sharp += part*(.9+.1*part)*${paper.dye}*mix(sqrt(t),t*1.3333,saturate((wide-1.0)*3.0))/(wide*wide); }
    }
  }}
  return vec2f(smooth_*(1.0-show),sharp*show);
}
// Light passing the silver grains of black-and-white paper, and their edges.
fn silverLayer(q: Place, l: f32, foot: f32, seed: u32) -> f32 {
  let grid = lattice(q,5,3); let mean = l/${silverArea.toFixed(5)}*.36; var light = 1.0;
  for (var j=-1; j<=1; j++) { for (var i=-1; i<=1; i++) {
    let c = grid.index+vec2i(i,j); let u = speck(c,seed+48u).x; var p = exp(-mean); var sum = p;
    for (var k=0; k<24; k++) {
      // As many as poisson(mean,u). Where the density changes the last one gets
      // smaller until it is gone, so none is cut through.
      let grown = saturate((u-sum)/max(1e-7,min(.08333,2.0*min(sum,1.0-sum)))+.5); if (grown <= 0.0) { break; } p *= mean/f32(k+1); sum += p;
      let r = speck(c,seed+50u+u32(k)*8u); let d = (vec2f(f32(i),f32(j))+r.xy-grid.part)*.6;
      let far = length(d); if (far > .56) { continue; }
      let a = atan2(d.y,d.x); let turn = fract(r.w*vec2f(1.0,257.0))*6.2831853;
      let edge = ${paper.silver}*sqrt(grown)*(.7+.6*r.z)*(1.0+.22*sin(2.0*a+turn.x)+.14*sin(3.0*a+turn.y));
      // A smooth mound, bump µm high, which ends where the search for grains does.
      let mound = 1.0-far*far/.3136; BUMPS -= d*(mound*mound*grown*${(6 * paper.bump / .3136).toFixed(4)});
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
  let cloud = grainAt(2u).w;
  return clouds(m.xy,pixel,cloud,max(0.0,m.z*m.z-cloud*cloud)+.2*small*small,u32(grainAt(${4 + levels * 3}u)[n])*4096u+1u)*m.w;
}
// −ln of the colour of the paper under these amounts of its three dyes.
fn tint(amount: vec3f) -> vec3f {
  let a = clamp(amount,vec3f(0),vec3f(${cubeMost}.0)); let i = min(floor(sqrt(a/${cubeMost}.0)*${cubeSide - 1}.0),vec3f(${cubeSide - 2}.0));
  let low = i*i*${(cubeMost / (cubeSide - 1) ** 2).toFixed(5)}; let f = saturate((a-low)/((2.0*i+1.0)*${(cubeMost / (cubeSide - 1) ** 2).toFixed(5)})); var total = vec3f(0);
  for (var k=0u; k<8u; k++) {
    let o = vec3u(k&1u,(k>>1u)&1u,k>>2u); let w = mix(1.0-f,f,vec3f(o)); let q = vec3u(i)+o;
    total += w.x*w.y*w.z*grainAt(${cubeAt}u+q.x*${cubeSide ** 2}u+q.y*${cubeSide}u+q.z).rgb;
  }
  return total;
}
// print: colour of the picture here, 0 to 1. foot: size of a screen pixel, µm.
fn magnified(print: vec3f, uv: vec2f, q: Place, foot: f32) -> vec3f {
  BUMPS = vec2f(0); let info = grainAt(0u); if (foot > max(info.z,1.0)*2.5) { return print; }
  let at = vec2f(q.whole)+q.part; let seed = (u32(grainAt(1u).w)+1024u)*4096u; let pitch = info.z;
  var d = -log(clamp(print,vec3f(.0005),vec3f(1)))/2.302585; var film = vec3f(0); var change = vec3f(0);
  for (var n=0u; n<u32(info.y); n++) { film += filmGrain(uv,n,foot); }
  // The colour of the paper itself is no dye. Counted from there, the grain of
  // the film fades out toward white, where the paper has nothing to show it with.
  let bare = select(vec3f(${(silverBase - Math.log10(.985)).toFixed(5)}),tint(vec3f(0))/2.3025851,info.w > .5);
  for (var c=0u; c<3u; c++) {
    let t = clamp(select(d[c],max(0.0,d[c]-bare[c])/(${levelStep}-bare[c])*${levelStep},d[c] < ${levelStep})/${levelStep},0.0,${levels - 1}.0-.001); let i = 4u+c*${levels}u+u32(t);
    change += mix(grainAt(i).rgb,grainAt(i+1u).rgb,fract(t))*film[c];
  }
  d = max(vec3f(0),d+change);
  // Light spreads in the white base before it returns. So the way in passes
  // the average of the dyes, and only the way out the ones right here.
  let l = d*1.1512925; let once = exp(-l);
  // Uneven dye lets more light through than the same dye spread evenly.
  let power = max(0.0,.3930/(foot*foot)-1.0/(pitch*pitch));
  let close = 1.0-smoothstep(select(.35,.75,info.w > .5),select(.7,1.3,info.w > .5),foot); var here = vec3f(0); var soft = once;
  if (info.w < .5) {
    // The paper itself is no silver: its colour lies evenly under the grains.
    let silver = max(0.0,l.g-${((silverBase - Math.log10(.985)) * 1.1512925).toFixed(5)});
    if (close < 1.0) { let a = silver*${silverArea.toFixed(5)}; soft = once*exp(finer(at,pitch,.45*foot,seed+257u).x*sqrt(a)-.5*a*power); }
    if (close > 0.0) {
      for (var k=0; k<4; k++) {
        let o = (vec2f(f32(k&1),f32(k>>1))-.5)*foot*.5; here += silverLayer(moved(q,o),silver,foot*.5,seed+512u)*vec3f(.25);
      }
      here *= once/max(1e-6,exp(-silver)); BUMPS *= .25*close;
    }
    return clamp(once*mix(soft,here,close),vec3f(0),vec3f(1));
  }
  // How much of each dye gives this colour, on the way in and out together.
  let dyes = array<vec3f,3>(grainAt(1u).rgb,grainAt(2u).rgb,grainAt(3u).rgb);
  let goal = d*2.3025851; var a = l; for (var n=0; n<5; n++) { a = max(vec3f(1e-5),a+.5*(goal-tint(2.0*a))); }
  let whole = tint(2.0*a); var p = vec3f(0); for (var c=0u; c<3u; c++) { p[c] = shareOf(a[c]-.002); }
  // A microscope opens its lens as it magnifies, and then has little depth: at
  // 500 times only one layer is sharp. Cyan lies on top, then magenta, then
  // yellow, about 2.2 µm apart in 9 µm of gelatin. It is focused on the middle.
  let sine = clamp(.3/foot,.1,.8)/1.53; let slant = sine/sqrt(1.0-sine*sine);
  // Clouds too small to tell apart: more in one place and less in another.
  let apart = .2025*foot*foot+.25; let g = finer(at,pitch,sqrt(apart),seed+257u);
  let spread = CLOUD_AREA*(1.0-p)*max(0.0,.0795775/apart-1.0/(pitch*pitch))+1e-4;
  let mean = a*spread/log(1.0+spread); let s = sqrt(log(1.0+spread/mean)); let wash = mean*exp(s*g-.5*s*s);
  if (close < 1.0) {
    var lost = -a.x*dyes[0]-a.y*dyes[1]-a.z*dyes[2];
    for (var c=0u; c<3u; c++) { lost += mean[c]/spread[c]*log(1.0+spread[c]*dyes[c]); }
    soft = exp(whole-tint(a+wash)+lost);
  }
  if (close > 0.0) {
    var sharp = -a.x*dyes[0]-a.y*dyes[1]-a.z*dyes[2];
    for (var c=0u; c<3u; c++) { for (var k=0u; k<3u; k++) { sharp[k] += sideOf(p[c],dyes[c][k]); } }
    let samples = select(1,4,foot > .45);
    for (var k=0; k<samples; k++) {
      let o = select(vec2f(0),(vec2f(f32(k&1),f32(k>>1))-.5)*foot*.5,samples > 1); let m = moved(q,o); var x = vec3f(0);
      for (var c=0u; c<3u; c++) { let layer = dyeLayer(m,c,p[c],foot,.65*slant,select(1.1*slant,0.0,c == 1u),seed+1024u); x[c] = layer.x+layer.y; }
      here += exp(whole-tint(a+x)+sharp)/f32(samples);
    }
    BUMPS *= close/f32(samples);
  }
  return clamp(once*once*mix(soft,here,close),vec3f(0),vec3f(1));
}
fn moved(q: Place, o: vec2f) -> Place { let p = q.part+o; let w = floor(p); return Place(q.whole+vec2i(w),p-w); }
`
