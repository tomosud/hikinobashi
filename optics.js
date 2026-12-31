// Geometry shared by the exposure and the 3D view, so what you see is what
// lands on the paper. Lengths are in paper widths (250 mm), height is z.
import { geometryWGSL } from './geometry.js'
import { celMany, gelWGSL } from './gels.js'
import { boundsOf as plantBounds, firstKind, plantDistance, plants, plantWGSL } from './plants.js'

export const paperMM = 250
export const toolFloats = 24
export const gelKind = 9, celKind = 10
// Outline (in paper widths at scale 1), thickness in mm, and resting place.
// endless: in use, the sheet goes on outside the part you see, however far, so
// that no light passes around it. front: rests before the paper, whatever its shape.
const outlines = [
  { id: 'card', label: 'Card', kind: 1, thick: 2.2, bounds: [-.15, -.2, .15, .2], rest: [-.86, -.2, .06] },
  { id: 'burn', label: 'Burning card', kind: 2, thick: 2.2, bounds: [-.17, -.17, .17, .17], rest: [-.86, .19, -.05], endless: true },
  { id: 'disc', label: 'Dodging disc', kind: 3, thick: 1.4, bounds: [-.05, -.05, .384, .064], rest: [.72, -.28, .12] },
  { id: 'oval', label: 'Oval', kind: 4, thick: 1.4, bounds: [-.0865, -.049, .404, .054], rest: [.72, -.12, -.03] },
  { id: 'wedge', label: 'Triangle', kind: 5, thick: 3, bounds: [-.152, -.132, .152, .112], rest: [.74, .07, .3] },
  { id: 'edge', label: 'Straight edge', kind: 6, thick: 5, bounds: [-.021, -.42, .021, .42], rest: [-.03, .43, 1.5708], front: true },
  { id: 'hand', label: 'Hand', kind: 7, thick: 17, bounds: [-.135, -.182, .095, .965], rest: [.15, 1.2, 0], front: true },
  { id: 'gradient', label: 'Gradient', kind: 8, thick: .8, bounds: [-.15, -.17, .15, .17], rest: [-.86, .57, .04], endless: true },
  ...plants.map((p, i) => ({ id: p.id, label: p.label, kind: firstKind + i, thick: p.layers[2] * paperMM + 1, bounds: plantBounds(p), plant: true,
    ...[{ rest: [-.36, .68, .05], front: true }, { rest: [.9, .5, 1.25] }, { rest: [.27, .66, -.12], front: true }][i] })),
  // gel: which band it passes, from 1. film: light goes through, coloured.
  ...['red', 'green', 'blue'].map((id, i) => ({ id, label: id[0].toUpperCase() + id.slice(1) + ' filter', kind: gelKind, gel: i + 1, film: true, thick: .2, bounds: [-.13, -.1, .13, .1], rest: [[-.64, -.63, .04], [-.35, -.64, -.03], [-.06, -.63, .02]][i] })),
  { id: 'cel', label: 'Cel', kind: celKind, film: true, thick: .2, bounds: [-.25, -.1667, .25, .1667], rest: [.64, -.64, -.03] },
]

const reachOf = ([a, b, c, d]) => Math.max(Math.hypot(a, b), Math.hypot(c, d), Math.hypot(a, d), Math.hypot(c, b))
// base: the tool this one is like. First comes one of each, then the other cels,
// and then places for more of any other tool: see addTo() in motion.js.
export const shapes = outlines.map((s, i) => ({ ...s, reach: reachOf(s.bounds), base: i }))
export const celAt = shapes.findIndex(s => s.kind === celKind), spares = 8
for (let i = 0; i < celMany; i++) {
  const [x, y, a] = shapes[celAt].rest
  shapes[celAt + i] = { ...shapes[celAt], cel: i, rest: [x + .05 * i, y + .045 * i, a + .05 * i] }
}
export const firstSpare = shapes.length
for (let i = 0; i < spares; i++) shapes.push({ ...shapes[0] })
export const toolSlots = shapes.length
export const isCel = i => i !== null && shapes[i]?.kind === celKind
export const celSlots = [...Array(celMany).keys()].map(i => celAt + i)
// A cel takes the proportions of its picture, width by height. Its long side is
// half as long as the sheet of paper.
export function shapeCel(aspect = 1.5, slot = celAt) {
  const w = .25 * Math.min(1, aspect), h = w / aspect
  Object.assign(shapes[slot], { aspect, width: 2 * w, bounds: [-w, -h, w, h], reach: Math.hypot(w, h) })
}
celSlots.forEach(i => shapeCel(1.5, i))

// How soft an edge can be made, as the reach of its blur at scale 1. Softer than
// this, the smallest part of the tool would no longer stop the light.
const softest = { 1: .1, 2: .03, 3: .05, 4: .045, 5: .06, 6: .021, 7: 0, 8: .1 }
export const feather = (kind, soft, scale) => (softest[kind] ?? .03) * soft * scale
const length2 = (x, y) => Math.hypot(x, y)
const box = (x, y, w, h, r) => {
  const a = Math.abs(x) - w + r, b = Math.abs(y) - h + r
  return length2(Math.max(a, 0), Math.max(b, 0)) + Math.min(0, Math.max(a, b)) - r
}
const capsule = (x, y, ax, ay, bx, by, ra, rb = ra) => {
  const px = x - ax, py = y - ay, dx = bx - ax, dy = by - ay
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)))
  return length2(px - dx * t, py - dy * t) - (ra + (rb - ra) * t)
}
const blend = (a, b, k) => { const h = Math.max(0, k - Math.abs(a - b)) / k; return Math.min(a, b) - h * h * k / 4 }
// Finger and palm bones: start, end, radii. A relaxed open right hand.
const bones = [
  [-.004, .03, .002, .115, .052, .046], [-.036, .0, -.052, -.082, .0165, .0135], [-.052, -.082, -.055, -.138, .0135, .0105],
  [-.011, -.012, -.015, -.106, .017, .0138], [-.015, -.106, -.014, -.168, .0138, .0108],
  [.015, -.008, .022, -.095, .0165, .0132], [.022, -.095, .025, -.150, .0132, .0104],
  [.04, .008, .057, -.064, .0148, .0118], [.057, -.064, .064, -.108, .0118, .0094],
  [-.04, .095, -.092, .046, .021, .0168], [-.092, .046, -.118, -.003, .0168, .013],
  [.004, .12, .03, .9, .042, .06],
]
const hole = .03, ramp = .24 // radius of the hole, and length of the gradient, at scale 1
const start = .05 // how softly the gradient sets in, as a share of its length
// Light which a gradient lets through, u: 0 at its clear end to 1 at its dark
// one. Its lightness for the eye (L*) falls evenly. Evenly falling light would
// look clear up to the middle and then turn dark at once, on the card and even
// more so in a print.
const low = (16 / 116) ** 3
const bend = u => u <= -start ? 0 : u >= start ? u : (u + start) ** 2 / (4 * start)
export const wedge = u => (((100 * (1 - bend(u) + bend(u - 1)) + 16) / 116) ** 3 - low) / (1 - low)
// How much larger a tool is than at scale 1. The size of a burning card is that
// of its hole. The card itself only keeps a border around it.
export const extent = (kind, scale) => kind === 2 ? Math.max(1, (hole * scale + .07) / .17) : scale
// Signed distance to the outline, negative inside.
export function outline(kind, x, y, scale = 1) {
  switch (kind) {
    case 1: return box(x, y, .15, .2, .004)
    case 2: { const w = .17 * extent(2, scale) / scale; return Math.max(box(x, y, w, w, .004), hole - length2(x, y)) }
    case 3: return Math.min(length2(x, y) - .05, capsule(x, y, .045, .01, .38, .06, .0018))
    case 4: { const s = .55; const k = length2(x * s, y); return Math.min((k - .047) * (k / Math.max(1e-6, length2(x * s * s, y))), capsule(x, y, .08, .008, .4, .05, .0018)) }
    case 5: { const a = .15 / length2(.15, .24), b = .24 / length2(.15, .24); return Math.max(y - .11, Math.abs(x) * b - (y + .13) * a) }
    case 6: return box(x, y, .021, .42, .002)
    case 7: return bones.reduce((d, b, i) => i === 0 ? capsule(x, y, ...b) : blend(d, capsule(x, y, ...b), i === 9 ? .03 : .014), 0)
  }
  if (kind === 8) return box(x, y, .15, .17, .004)
  if (kind === gelKind) return box(x, y, .13, .1, .004)
  if (kind === celKind) return box(x, y, cel.bounds[2], cel.bounds[3], 0)
  return kind >= firstKind ? plantDistance(kind, x, y) : 1e3
}

// The negative of a tool is a card with its shape cut out: the middle and half
// size of that card at scale 1, without its margin. No wire holds it.
const margin = .045
const frames = Object.fromEntries(shapes.map(({ kind, bounds: [a, b, c, d] }) => [kind, kind === 3 ? [0, 0, .05, .05] : kind === 4 ? [0, 0, .0855, .047] : [(a + c) / 2, (b + d) / 2, (c - a) / 2, (d - b) / 2]]))
// Distance to a tool as you see it, in paper widths. The burning card turns into
// a disc, and the gradient changes its ends.
export function face(kind, x, y, scale, negative) {
  if (!negative || kind >= 8 && kind <= celKind) return outline(kind, x / scale, y / scale, scale) * scale
  if (kind === 2) return length2(x, y) - hole * scale
  const [a, b, w, h] = frames[kind].map(v => v * scale)
  return box(x - a, y - b, w + margin, h + margin, .004)
}

const n = v => { const s = String(v); return /[.e]/.test(s) ? s : s + '.0' }
// Whoever includes this supplies toolAt(i), reading from its own buffer.
// And plantEdge, plantSoft and plantSmp, see plants.js.
// celWGSL of gels.js, and celSheet(id) for how each cel is curled.
const byKind = f => { const list = Array(Math.max(...shapes.map(s => s.kind)) + 1).fill('vec4f(0)'); shapes.forEach(s => { list[s.kind] = `vec4f(${f(s).map(v => n(Number(v.toFixed(5))))})` }); return `array<vec4f,${list.length}>(${list.join(',')})` }
export const opticsWGSL = geometryWGSL + plantWGSL + gelWGSL + /* wgsl */`
const PI = 3.14159265;
struct Tool { a: vec4f, b: vec4f, c: vec4f, d: vec4f, e: vec4f, f: vec4f }  // start xyz+scale, cos sin thickness kind, end… , in the beam, reach, how endless at start and end, which filter, which cel | how much a negative, start and end, softness, start and end
// The tools stay in the storage buffer. Copying them into a local for each
// pixel, to index them there, cost more than all the shading together.
struct Pose {
  pose: vec4f,    // paper x, y, angle, tilt
  corners: vec4f, // curl at each corner
  lens: vec4f,    // height, image width, 1/distance to the sharp picture, aperture radius
  light: vec4f,   // gain, seconds, beam strength on screen, colour
  goal: vec4f,    // paper at the end of the step
  pivot: vec4f,   // edge or corner lifted by the tilt; z: whether the sheet is bent
  edges: vec4f,
  goalCorners: vec4f, goalEdges: vec4f,
  goalLens: vec4f, // the optics also move; pivot.w is their gain at the end
  film: vec4f,    // proportions of the negative, width by height; how many tools to look at
}
// The cel curls like the paper. sides: its tilt at the start and the end, and
// the edge it lifts. shape: width by height, width at scale 1, whether it is bent.
struct Cel { corners: vec4f, edges: vec4f, goalCorners: vec4f, goalEdges: vec4f, sides: vec4f, shape: vec4f }
struct Frame { pose: Pose, cels: array<Cel,${celMany}>, tools: array<Tool,${toolSlots}> }
fn box2(p: vec2f, h: vec2f, r: f32) -> f32 { let q = abs(p)-h+r; return length(max(q,vec2f(0)))+min(0.0,max(q.x,q.y))-r; }
fn capsule(p: vec2f, a: vec2f, b: vec2f, ra: f32, rb: f32) -> f32 {
  let d = b-a; let t = saturate(dot(p-a,d)/dot(d,d)); return length(p-a-d*t)-mix(ra,rb,t);
}
fn blend(a: f32, b: f32, k: f32) -> f32 { let h = max(0.0,k-abs(a-b))/k; return min(a,b)-h*h*k*.25; }
fn handOutline(p: vec2f) -> f32 {
  var d = capsule(p,vec2f(${bones[0].slice(0, 2).map(n)}),vec2f(${bones[0].slice(2, 4).map(n)}),${n(bones[0][4])},${n(bones[0][5])});
  ${bones.slice(1).map((b, i) => `d = blend(d,capsule(p,vec2f(${b.slice(0, 2).map(n)}),vec2f(${b.slice(2, 4).map(n)}),${n(b[4])},${n(b[5])}),${i === 8 ? '.03' : '.014'});`).join('\n  ')}
  return d;
}
fn wire(kind: i32, p: vec2f) -> f32 {
  if (kind == 3) { return capsule(p,vec2f(.045,.01),vec2f(.38,.06),.0018,.0018); }
  return capsule(p,vec2f(.08,.008),vec2f(.4,.05),.0018,.0018);
}
fn extent(kind: i32, scale: f32) -> f32 { return select(scale,max(1.0,(${n(hole)}*scale+.07)/.17),kind == 2); }
// Distance to the edge of a tool, in paper widths. p: from its middle, turned
// back with it. more: how far it goes on beyond what you see.
fn cut(kind: i32, p: vec2f, scale: f32, more: f32) -> f32 {
  if (kind == 2) { return max(box2(p,vec2f(.17*extent(2,scale)+more),.004),${n(hole)}*scale-length(p)); }
  if (kind == 8) { return box2(p,vec2f(.15,.17)*scale+more,.004); }
  if (kind == ${gelKind}) { return box2(p,vec2f(.13,.1)*scale,.004); }
  return blade(kind,p/scale)*scale;
}
// Light lost in a gradient which is dark on the far side. As wedge() above,
// with the blur of the lens and of the way it moves. For a cube, as it is
// between its ends, the blur adds exactly this much. The ends get softer.
fn bent(u: f32, a: f32) -> f32 { return select(select((u+a)*(u+a)/(4.0*a),u,u >= a),0.0,u <= -a); }
fn gradient(y: f32, scale: f32, radius: f32, way: f32) -> f32 {
  let w = ${n(ramp)}*scale; let spread = (.25*radius*radius+way*way/12.0)/(w*w); let a = sqrt(${n(start * start)}+3.0*spread);
  let u = .5-y/w; let inside = saturate((u+a)/(2.0*a))-saturate((u-1.0+a)/(2.0*a));
  let v = (100.0*(1.0-bent(u,a)+bent(u-1.0,a))+16.0)/116.0;
  return 1.0-saturate((v*v*v+3.0*v*spread*${n((100 / 116) ** 2)}*inside-${low.toFixed(6)})/${(1 - low).toFixed(6)});
}
fn blade(kind: i32, p: vec2f) -> f32 {
  switch (kind) {
    case 1: { return box2(p,vec2f(.15,.2),.004); }
    case 3: { return length(p)-.05; }
    case 4: { let s = .55; let q = vec2f(p.x*s,p.y); let k = length(q); return (k-.047)*(k/max(1e-6,length(vec2f(q.x*s,q.y)))); }
    case 5: { return max(p.y-.11,abs(p.x)*.84799830-(p.y+.13)*.52999894); }
    case 6: { return box2(p,vec2f(.021,.42),.002); }
    case 7: { return handOutline(p); }
    default: { return 1e3; }
  }
}
fn boundsOf(kind: i32) -> vec4f { return ${byKind(s => s.bounds)}[kind]; }

// The card around the shape of a negative, and the whole of what you see of it.
fn border(kind: i32, p: vec2f, scale: f32, more: f32) -> f32 {
  let b = frameOf(kind)*scale; return box2(p-b.xy,b.zw+${margin}+more,.004);
}
fn frameOf(kind: i32) -> vec4f { return ${byKind(s => frames[s.kind])}[kind]; }
fn faceOf(kind: i32, p: vec2f, scale: f32, negative: bool) -> f32 {
  if (!negative || kind == 8) { return cut(kind,p,scale,0.0); }
  if (kind == 2) { return length(p)-${n(hole)}*scale; }
  var d = 0.0;
  if (kind >= ${firstKind}) { let q = plantAt(kind,p/scale).xyz; d = min(q.x,min(q.y,q.z))*scale; } else { d = cut(kind,p,scale,0.0); }
  return max(border(kind,p,scale,0.0),-d);
}
// Share of a round aperture hidden by a straight edge, u = -distance/radius,
// and its integral. The latter averages an edge sweeping across the lens.
fn hidden(u: f32) -> f32 { let c = clamp(u,-1.0,1.0); return .5+(asin(c)+c*sqrt(max(0.0,1.0-c*c)))/PI; }
fn hiddenSum(u: f32) -> f32 {
  if (u >= 1.0) { return u; } if (u <= -1.0) { return 0.0; }
  let s = sqrt(1.0-u*u); return .5*u+(u*asin(u)+s-s*s*s/3.0)/PI;
}
fn sweep(d0: f32, d1: f32, radius: f32) -> f32 {
  let a = -d0/radius; let b = -d1/radius;
  if (abs(a-b) < .02) { return hidden(.5*(a+b)); }
  return saturate((hiddenSum(b)-hiddenSum(a))/(b-a));
}
// The lamps of the room are so large that their blur is often wider than the
// tool, and light comes past both its sides. There the nearest edge alone would
// make the shadow too dark, with a crease along its middle. Share of the lamp
// behind a strip, behind a disc, and behind each tool. radius: of the lamp, as
// the tool shows it.
fn strip(x: f32, half: f32, radius: f32) -> f32 { return hidden((half-x)/radius)-hidden((-half-x)/radius); }
fn overBox(p: vec2f, half: vec2f, radius: f32) -> f32 { return strip(p.x,half.x,radius)*strip(p.y,half.y,radius); }
fn overDisc(d: f32, r: f32, radius: f32) -> f32 {
  if (d >= r+radius) { return 0.0; }
  let k = min(r,radius); if (d <= abs(r-radius)) { return k*k/(radius*radius); }
  let a = clamp((d*d+radius*radius-r*r)/(2.0*d*radius),-1.0,1.0); let b = clamp((d*d+r*r-radius*radius)/(2.0*d*r),-1.0,1.0);
  return (radius*radius*acos(a)+r*r*acos(b)-.5*sqrt(max(0.0,(r+radius-d)*(d+r-radius)*(d-r+radius)*(d+r+radius))))/(PI*radius*radius);
}
fn roomShare(kind: i32, p: vec2f, scale: f32, radius: f32) -> f32 {
  switch (kind) {
    case 1: { return overBox(p,vec2f(.15,.2)*scale,radius); }
    case 2: { return max(0.0,overBox(p,vec2f(.17*extent(2,scale)),radius)-overDisc(length(p),${n(hole)}*scale,radius)); }
    case 3: { return overDisc(length(p),.05*scale,radius); }
    case 6: { return overBox(p,vec2f(.021,.42)*scale,radius); }
    case 8: { return overBox(p,vec2f(.15,.17)*scale,radius); }
    default: {}
  }
  // No formula for these: the lamp in 19 parts, each small beside the tool.
  var sum = hidden(-cut(kind,p,scale,0.0)/(radius*.23));
  for (var i=0; i<18; i++) {
    let outer = i >= 6; let a = select((f32(i)+.5)/6.0,f32(i-6)/12.0,outer)*2.0*PI;
    sum += hidden(-cut(kind,p+vec2f(cos(a),sin(a))*radius*select(.4,.8,outer),scale,0.0)/(radius*.23));
  }
  return sum/19.0;
}
// Fraction of an area light (at 'lamp', radius 'size') seen from point p.
fn visible(p: vec3f, lamp: vec3f, size: f32, grain: f32, f: ptr<function,Pose>, skip: i32) -> f32 {
  return visibleAlong(p,p,lamp,size,grain,f,skip,false);
}
// As above for a point which itself moves from p to e with the paper.
fn visibleAlong(p: vec3f, e: vec3f, lamp: vec3f, size: f32, grain: f32, f: ptr<function,Pose>, skip: i32, beam: bool) -> f32 {
  return visibleBetween(p,e,lamp,size,lamp,size,grain,skip,beam);
}
// Light past the twigs and leaves of a plant. Each of its three layers hides its
// own share of the lens. A step longer than the blur is taken in pieces.
fn throughPlant(p: vec3f, e: vec3f, lamp: vec3f, size: f32, then: vec3f, thenSize: f32, grain: f32, t: Tool) -> f32 {
  // Cut out of a card, all of it lies at one height.
  let kind = i32(t.b.w); let up = plantLayers(kind)*(1.0-.5*(t.f.x+t.f.y)); var light = 1.0; let soft = .5*(t.f.z+t.f.w);
  if (grain > .001) {
    let h = (t.a.z+up.y*t.a.w-p.z)/(lamp.z-p.z); if (h < 1e-5) { return 1.0; }
    let q = p.xy+(lamp.xy-p.xy)*h-t.a.xy; let radius = max(grain,length(vec2f(size*h,soft))); let reach = t.d.w*t.a.w+radius;
    if (dot(q,q) > reach*reach) { return 1.0; }
    return plantGlance(kind,vec2f(t.b.x*q.x+t.b.y*q.y,t.b.x*q.y-t.b.y*q.x)/t.a.w,radius/t.a.w);
  }
  for (var layer=0; layer<3; layer++) {
    let h0 = (t.a.z+up[layer]*t.a.w-p.z)/(lamp.z-p.z); let h1 = (t.c.z+up[layer]*t.c.w-e.z)/(then.z-e.z);
    if (h0 < 1e-5 && h1 < 1e-5) { continue; }
    let q0 = p.xy+(lamp.xy-p.xy)*h0-t.a.xy; let q1 = e.xy+(then.xy-e.xy)*h1-t.c.xy;
    let radius = max(grain,length(vec2f(.5*(size*max(h0,0.0)+thenSize*max(h1,0.0)),soft)));
    let reach = t.d.w*max(t.a.w,t.c.w)+radius+distance(q0,q1);
    if (min(dot(q0,q0),dot(q1,q1)) > reach*reach) { continue; }
    let r0 = vec2f(t.b.x*q0.x+t.b.y*q0.y,t.b.x*q0.y-t.b.y*q0.x)/t.a.w;
    let r1 = vec2f(t.d.x*q1.x+t.d.y*q1.y,t.d.x*q1.y-t.d.y*q1.x)/t.c.w;
    let r = radius/(.5*(t.a.w+t.c.w)); let way = distance(r0,r1);
    let parts = clamp(i32(ceil(way/max(.0012,r*.9))),1,8); var share = 0.0;
    // Between the pieces the blur is widened by the length of one of them.
    let wide = sqrt(r*r+way*way/f32(parts*parts)*.33);
    for (var i=0; i<parts; i++) { share += plantCover(kind,layer,mix(r0,r1,(f32(i)+.5)/f32(parts)),wide); }
    light *= 1.0-share/f32(parts);
  }
  return light;
}
// And for a lens which moves, or opens, from 'lamp' to 'then'.
fn visibleBetween(p: vec3f, e: vec3f, lamp: vec3f, size: f32, then: vec3f, thenSize: f32, grain: f32, skip: i32, beam: bool) -> f32 {
  var light = 1.0;
  for (var i=0; i<toolCount(); i++) {
    if (i == skip) { continue; }
    let kind = i32(toolAt(i).b.w); if (kind == 0 || kind == ${gelKind} || kind == ${celKind}) { continue; }
    let t = toolAt(i);
    if ((beam && t.d.z == 0.0)) { continue; }
    var blocked = 0.0; let negative = .5*(t.f.x+t.f.y); let soft = .5*(t.f.z+t.f.w);
    let size0 = extent(kind,t.a.w); let size1 = extent(kind,t.c.w);
    let more = select(vec2f(0),t.e.xy*9.0,beam);
    if (kind >= ${firstKind}) {
      var open = throughPlant(p,e,lamp,size,then,thenSize,grain,t);
      if (negative > 0.0) {
        let h0 = (t.a.z-p.z)/(lamp.z-p.z); let h1 = (t.c.z-e.z)/(then.z-e.z);
        if (h0 >= 1e-5 || h1 >= 1e-5) {
          let q0 = p.xy+(lamp.xy-p.xy)*h0-t.a.xy; let q1 = e.xy+(then.xy-e.xy)*h1-t.c.xy;
          let r0 = vec2f(t.b.x*q0.x+t.b.y*q0.y,t.b.x*q0.y-t.b.y*q0.x); let r1 = vec2f(t.d.x*q1.x+t.d.y*q1.y,t.d.x*q1.y-t.d.y*q1.x);
          let clear = max(grain,.5*(size*max(h0,0.0)+thenSize*max(h1,0.0))); var card = 0.0;
          if (beam) { card = sweep(border(kind,r0,t.a.w,more.x),border(kind,r1,t.c.w,more.y),clear); }
          else { let b = frameOf(kind)*t.a.w; card = overBox(r0-b.xy,b.zw+${margin},clear); }
          open = mix(open,1.0-card*open,negative);
        }
      }
      light *= open; continue;
    }
    // Printing light meets both faces. For the room light, on screen only, one
    // layer through the middle is enough.
    for (var side=0; side<select(1,2,beam); side++) {
      let rise = select(.5,f32(side),beam)*t.b.z;
      let h0 = (t.a.z+rise-p.z)/(lamp.z-p.z); let h1 = (t.c.z+rise-e.z)/(then.z-e.z);
      if (h0 < 1e-5 && h1 < 1e-5) { continue; }
      let q0 = p.xy+(lamp.xy-p.xy)*h0-t.a.xy; let q1 = e.xy+(then.xy-e.xy)*h1-t.c.xy;
      // A soft edge adds its own blur to that of the lens.
      let clear = max(grain,.5*(size*max(h0,0.0)+thenSize*max(h1,0.0))); let radius = length(vec2f(clear,soft));
      let reach = t.d.w*max(size0,size1)+radius+distance(q0,q1)+select(0.0,.07,negative > 0.0);
      if (more.x+more.y == 0.0 && min(dot(q0,q0),dot(q1,q1)) > reach*reach) { continue; }
      let r0 = vec2f(t.b.x*q0.x+t.b.y*q0.y,t.b.x*q0.y-t.b.y*q0.x);
      let r1 = vec2f(t.d.x*q1.x+t.d.y*q1.y,t.d.x*q1.y-t.d.y*q1.x);
      var share = 0.0;
      if (beam) { share = sweep(cut(kind,r0,t.a.w,more.x),cut(kind,r1,t.c.w,more.y),radius); }
      else { share = roomShare(kind,r0,t.a.w,radius); }
      if (kind == 8) { let y = .5*(r0.y+r1.y); let s = .5*(t.a.w+t.c.w); share *= mix(gradient(y,s,radius,r1.y-r0.y),gradient(-y,s,radius,r1.y-r0.y),negative); }
      if (kind == 3) { let k = .05*t.a.w/radius; share = min(share,k*k); }
      // Light only where the shape was. The burning card leaves its disc.
      var other = share;
      if (negative > 0.0 && kind == 2) {
        let k = ${n(hole)}*.5*(t.a.w+t.c.w)/radius; if (beam) { other = min(k*k,sweep(length(r0)-${n(hole)}*t.a.w,length(r1)-${n(hole)}*t.c.w,radius)); } else { other = overDisc(length(r0),${n(hole)}*t.a.w,radius); }
      } else if (negative > 0.0 && kind != 8) {
        var card = 0.0;
        if (beam) { card = sweep(border(kind,r0,t.a.w,more.x),border(kind,r1,t.c.w,more.y),clear); }
        else { let b = frameOf(kind)*t.a.w; card = overBox(r0-b.xy,b.zw+${margin},clear); }
        other = (1.0-share)*card;
      }
      if (kind == 3 || kind == 4) {
        // A rod thinner than the penumbra hides only its own width.
        let e0 = wire(kind,r0/t.a.w)*t.a.w; let e1 = wire(kind,r1/t.c.w)*t.c.w; let w = .0036*t.a.w;
        share = max(share,sweep(e0,e1,clear)-sweep(e0+w,e1+w,clear));
      }
      share = mix(share,other,negative);
      blocked = max(blocked,share);
    }
    light *= 1.0-blocked;
  }
  return light;
}

// Where a line from p to the lamp meets the cel. du, dv: how its picture moves
// by for each step across the bench. h: how far along the line. steep: cosine
// between the line and the face of the cel.
struct Meet { uv: vec2f, du: vec2f, dv: vec2f, h: f32, steep: f32 }
fn celFace(uv: vec2f, aspect: f32, corners: vec4f, edges: vec4f, pivot: vec2f, tilt: f32) -> vec3f {
  let s = deform(uv,aspect,corners,edges,pivot,tilt); return vec3f((s.xy-.5)*vec2f(1.0,1.0/aspect),s.z);
}
fn meetCel(p: vec3f, lamp: vec3f, at: vec4f, turn: vec2f, corners: vec4f, edges: vec4f, tilt: f32, c: Cel) -> Meet {
  let aspect = c.shape.x; let wide = c.shape.y*at.w; let dims = vec2f(1.0,1.0/aspect); let drop = lamp.z-p.z;
  let toward = (lamp.xy-p.xy)/drop; let h = (at.z-p.z)/drop; let q = p.xy+toward*(at.z-p.z)-at.xy;
  // From here on in widths of the cel, turned with it.
  let o = vec2f(turn.x*q.x+turn.y*q.y,turn.x*q.y-turn.y*q.x)/wide; let v = vec2f(turn.x*toward.x+turn.y*toward.y,turn.x*toward.y-turn.y*toward.x);
  var uv = o/dims+.5; var du = vec2f(1,0); var dv = vec2f(0,aspect); var up = 0.0; var steep = 1.0/sqrt(1.0+dot(v,v));
  if (tilt > 0.0 || any(corners > vec4f(0)) || any(edges > vec4f(0))) {
    for (var i=0; i<7; i++) {
      uv = clamp(uv,vec2f(-.03),vec2f(1.03));
      let a = celFace(uv,aspect,corners,edges,c.sides.zw,tilt);
      let x = (celFace(uv+vec2f(.002,0),aspect,corners,edges,c.sides.zw,tilt)-a)/.002; let y = (celFace(uv+vec2f(0,.002),aspect,corners,edges,c.sides.zw,tilt)-a)/.002;
      let miss = a.xy-o-v*a.z; let jx = x.xy-v*x.z; let jy = y.xy-v*y.z; var det = jx.x*jy.y-jy.x*jx.y; det = select(min(det,-1e-3),max(det,1e-3),det > 0.0);
      du = vec2f(jy.y,-jy.x)/det; dv = vec2f(-jx.y,jx.x)/det; up = a.z;
      uv -= clamp(vec2f(dot(du,miss),dot(dv,miss)),vec2f(-.4),vec2f(.4));
      steep = abs(dot(normalize(cross(x,y)),normalize(vec3f(v,1))));
    }
  }
  du = vec2f(turn.x*du.x-turn.y*du.y,turn.y*du.x+turn.x*du.y)/wide; dv = vec2f(turn.x*dv.x-turn.y*dv.y,turn.y*dv.x+turn.x*dv.y)/wide;
  return Meet(uv,du,dv,h+up*wide/drop,steep);
}
// Both faces of clear film turn light back, most where it only grazes them.
// Rounding can carry steep just past 1, and the power of a negative number is
// no number at all: one such pixel would turn a whole part of the view black.
fn clearFilm(steep: f32) -> f32 { let r = .0387+.9613*pow(saturate(1.0-steep),5.0); return (1.0-r)/(1.0+r); }
// Shares of red, green and blue light which get through the picture on the cel,
// over the opening of the lens and the way it moves in this step.
fn throughCel(p: vec3f, e: vec3f, lamp: vec3f, size: f32, then: vec3f, thenSize: f32, grain: f32, t: Tool, beam: bool) -> vec3f {
  let id = i32(t.e.w); let c = celSheet(id); let wide = c.shape.y*max(t.a.w,t.c.w);
  let h0 = (t.a.z-p.z)/(lamp.z-p.z); let h1 = (t.c.z-e.z)/(then.z-e.z);
  let q0 = p.xy+(lamp.xy-p.xy)*h0-t.a.xy; let q1 = e.xy+(then.xy-e.xy)*h1-t.c.xy;
  let reach = .5*wide*length(vec2f(1.0,1.0/c.shape.x))+max(grain,size*max(h0,0.0)+thenSize*max(h1,0.0))+distance(q0,q1)+c.shape.z*wide*.8*(1.0+length(lamp.xy-p.xy)/(lamp.z-p.z));
  if (min(dot(q0,q0),dot(q1,q1)) > reach*reach) { return vec3f(1); }
  let a = meetCel(p,lamp,t.a,t.b.xy,c.corners,c.edges,c.sides.x,c); var b = a;
  if (beam && (any(t.a != t.c) || any(t.b.xy != t.d.xy) || any(p != e) || any(lamp != then) || (c.shape.z > 0.0 && (any(c.corners != c.goalCorners) || any(c.edges != c.goalEdges) || c.sides.x != c.sides.y)))) {
    b = meetCel(e,then,t.c,t.d.xy,c.goalCorners,c.goalEdges,c.sides.y,c);
  }
  if (a.h < 1e-5 && b.h < 1e-5) { return vec3f(1); }
  let radius = max(grain,.5*(size*max(a.h,0.0)+thenSize*max(b.h,0.0))); let dim = celSize(id); let long = max(dim,vec2f(64));
  let texels = sqrt(abs(a.du.x*a.dv.y-a.du.y*a.dv.x)*long.x*long.y); let blur = radius*texels; let way = length((b.uv-a.uv)*long);
  let taps = clamp(1+i32(way/1.25+max(0.0,blur*blur-.6)*2.0),1,select(12,48,beam));
  let gap = max(1.0,max(way/f32(taps)*.8,blur*sqrt(PI/f32(taps))*.92)); let lod = log2(gap*dim.x/long.x);
  var seen = vec3f(0); var cover = 0.0;
  for (var i=0; i<taps; i++) {
    let r = sqrt(fract(f32(i)*.61803+.5))*radius*select(0.0,1.0,taps > 1); let turn = f32(i)*2.39996323; let d = vec2f(cos(turn),sin(turn))*r;
    let uv = mix(a.uv,b.uv,(f32(i)+.5)/f32(taps))+vec2f(dot(a.du,d),dot(a.dv,d));
    let s = celTexel(id,plantSmp,uv,lod,c.shape.w);
    let k = saturate(.5+min(uv,1.0-uv)*long/gap); let on = k.x*k.y;
    seen += (s.rgb+1.0-s.a)*on; cover += on;
  }
  seen /= f32(taps); cover /= f32(taps);
  return clearFilm(.5*(a.steep+b.steep))*clamp(FROM_SEEN*seen,vec3f(.0015)*cover,vec3f(cover))+1.0-cover;
}
// Shares of the three bands of light past every filter and the cel.
fn colourBetween(p: vec3f, e: vec3f, lamp: vec3f, size: f32, then: vec3f, thenSize: f32, grain: f32, skip: i32, beam: bool) -> vec3f {
  var left = vec3f(1);
  for (var i=0; i<toolCount(); i++) {
    let kind = i32(toolAt(i).b.w); if (i == skip || (kind != ${gelKind} && kind != ${celKind})) { continue; }
    let t = toolAt(i); if (beam && t.d.z == 0.0) { continue; }
    if (kind == ${celKind}) { left *= throughCel(p,e,lamp,size,then,thenSize,grain,t,beam); continue; }
    let h0 = (t.a.z-p.z)/(lamp.z-p.z); let h1 = (t.c.z-e.z)/(then.z-e.z); if (h0 < 1e-5 && h1 < 1e-5) { continue; }
    let q0 = p.xy+(lamp.xy-p.xy)*h0-t.a.xy; let q1 = e.xy+(then.xy-e.xy)*h1-t.c.xy; let radius = max(grain,.5*(size*max(h0,0.0)+thenSize*max(h1,0.0)));
    let r0 = vec2f(t.b.x*q0.x+t.b.y*q0.y,t.b.x*q0.y-t.b.y*q0.x); let r1 = vec2f(t.d.x*q1.x+t.d.y*q1.y,t.d.x*q1.y-t.d.y*q1.x);
    var share = 0.0; if (beam) { share = sweep(cut(kind,r0,t.a.w,0.0),cut(kind,r1,t.c.w,0.0),radius); } else { share = overBox(r0,vec2f(.13,.1)*t.a.w,radius); }
    left *= mix(vec3f(1),gelBands(i32(t.e.z)),share);
  }
  return left;
}

// Paper point: board position, height, and cosine of the local slope.
fn onBoard(uv: vec2f, aspect: f32, f: ptr<function,Pose>) -> vec4f {
  let s = deform(uv,aspect,(*f).corners,(*f).edges,(*f).pivot.xy,(*f).pose.w);
  let c = cos((*f).pose.z); let n = sin((*f).pose.z);
  let q = (s.xy-.5)*vec2f(1.0,1.0/aspect);
  return vec4f(vec2f(c*q.x-n*q.y,n*q.x+c*q.y)+(*f).pose.xy,s.z,s.w);
}
struct Ray { uv: vec2f, radius: f32, gain: f32 }
// Image point, circle of confusion (image widths) and falloff at a point.
fn image(p: vec3f, normal: vec3f, f: ptr<function,Pose>) -> Ray {
  let l = (*f).lens; let drop = l.x-p.z;
  let onEasel = p.xy*l.x/drop;
  let uv = onEasel*vec2f(1.0,(*f).film.x)/l.y+.5;
  // Light from one point of the negative leaves the whole opening of the lens,
  // and meets again where the picture is sharp. l.z is one over that distance.
  // Diffraction widens every point: 0.42 × 550 nm × the working f-number, here
  // as a disc of the same deviation.
  let cone = l.w*abs(1.0-drop*l.z)*l.x/drop/l.y;
  let wave = .42*2.2e-6*l.x/max(1e-5,l.w)/l.y;
  let radius = sqrt(cone*cone+wave*wave);
  let toward = vec3f(-p.xy,drop); let d2 = dot(toward,toward); let cosine = toward.z/sqrt(d2);
  let facing = max(0.0,dot(normal,toward)/sqrt(d2));
  // Inverse square and the aperture's own foreshortening.
  return Ray(uv,radius,(*f).light.x*facing*cosine*l.x*l.x/d2);
}
fn atEnd(f: Pose) -> Pose {
  var g = f; g.pose = f.goal; g.corners = f.goalCorners; g.edges = f.goalEdges;
  g.lens = f.goalLens; g.light.x = f.pivot.w; return g;
}
fn paperNormal(uv: vec2f, aspect: f32, f: ptr<function,Pose>) -> vec3f {
  if ((*f).pivot.z == 0.0) { return vec3f(0,0,1); }
  let e = .0015;
  let x = onBoard(uv+vec2f(e,0),aspect,f).xyz-onBoard(uv-vec2f(e,0),aspect,f).xyz;
  let y = onBoard(uv+vec2f(0,e),aspect,f).xyz-onBoard(uv-vec2f(0,e),aspect,f).xyz;
  let v = cross(x,y); return normalize(v*sign(v.z+1e-12));
}
// Integrate the negative over the lens opening. A sunflower pattern covers
// the disc evenly; each tap reads the mip matching the gap between taps, so
// neither the pattern nor the coarse levels show.
fn throughLens(negative: texture_2d<f32>, smp: sampler, uv: vec2f, radius: f32, footprint: f32, taps: i32, turn: f32) -> vec4f {
  let dim = vec2f(textureDimensions(negative));
  let r = radius*dim.x;
  if (any(uv < vec2f(-radius*vec2f(1.0,dim.x/dim.y)-.01)) || any(uv > 1.01+radius*vec2f(1.0,dim.x/dim.y))) { return vec4f(0); }
  if (r < .45) { return textureSampleLevel(negative,smp,uv,log2(max(1.0,footprint))); }
  let count = clamp(i32(r*r*2.0)+6,6,taps);
  let gap = r*sqrt(PI/f32(count));
  let lod = log2(max(max(1.0,footprint),gap*.92));
  var total = vec4f(0); var weight = 0.0;
  for (var i=0; i<count; i++) {
    let s = (f32(i)+.5)/f32(count); let a = f32(i)*2.39996323+turn;
    // Slight spherical aberration rolls off the rim of the disc.
    let w = 1.0-.55*smoothstep(.62,1.0,s);
    total += w*textureSampleLevel(negative,smp,uv+vec2f(cos(a),sin(a))*sqrt(s)*r/dim,lod); weight += w;
  }
  return total/weight;
}
`
// Enlarger head geometry in paper widths for a frame, magnification and stop.
const nominal = 450 // lens to baseboard in mm when the image spans the paper
// How far the focus knob carries the lens away from the negative, as a share of
// the focal length. Slow around the sharp picture, a third at either end.
export const lensTravel = focus => .02 * focus + .33 * focus ** 3
// A thin lens. The head is set for the magnification you asked for, and the
// knob moves the lens alone. So the picture forms higher or lower, by the square
// of the magnification, and on the easel it also grows or shrinks a little.
// power: one over the distance behind the lens at which the picture is sharp.
// It passes zero, where the light leaves the lens parallel, and goes on below.
export function enlarger(frameMM, zoom, focus, fnumber) {
  const focal = nominal * frameMM / (frameMM + paperMM)
  const magnification = zoom * paperMM / frameMM
  const shift = focal * lensTravel(focus), object = focal * (1 + 1 / magnification) + shift, height = focal * (1 + magnification) - shift
  return {
    focal, magnification, shift, height: height / paperMM,
    width: frameMM * height / object / paperMM,
    power: (1 / focal - 1 / object) * paperMM,
    aperture: focal / fnumber / 2 / paperMM,
    gain: (8 / fnumber) ** 2 * (nominal / height) ** 2,
  }
}
// The pose of paper and lens, then the cels, then the tools.
export const celFloats = 44, perCel = 24, poseFloats = celFloats + perCel * celMany
export const curlsOf = i => celFloats + perCel * shapes[i].cel // where the curls of the cel in place i are
export const frameFloats = poseFloats + toolSlots * toolFloats

// Does a tool's oriented outline box overlap a centred w × h half-size rectangle?
export function overlaps(tool, shape, w, h) {
  const c = Math.cos(tool.angle), s = Math.sin(tool.angle), [x0, y0, x1, y1] = shape.bounds, size = extent(shape.kind, tool.scale), out = tool.neg && !shape.film ? margin / size : 0
  const corners = [[x0 - out, y0 - out], [x1 + out, y0 - out], [x1 + out, y1 + out], [x0 - out, y1 + out]].map(([x, y]) =>
    [tool.x + (c * x - s * y) * size, tool.y + (s * x + c * y) * size])
  const rect = [[-w, -h], [w, -h], [w, h], [-w, h]]
  return [[1, 0], [0, 1], [c, s], [-s, c]].every(([ax, ay]) => {
    const on = p => p.map(([x, y]) => x * ax + y * ay), a = on(corners), b = on(rect)
    return Math.max(...a) > Math.min(...b) && Math.max(...b) > Math.min(...a)
  })
}
// Can this tool touch the light between the lens and the picture?
export function inBeam(tool, shape, lens, zoom, aspect) {
  if (tool.z >= lens.height - .05) return false
  if ((shape.endless || tool.neg > 0 && !shape.film) && tool.spread > 0) return true
  const k = 1 - tool.z / lens.height, pad = lens.aperture * tool.z / lens.height + .01
  return overlaps(tool, shape, zoom / 2 * k + pad, zoom / 2 / aspect * k + pad)
}
