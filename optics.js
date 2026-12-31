// Geometry shared by the exposure and the 3D view, so what you see is what
// lands on the paper. Lengths are in paper widths (250 mm), height is z.
import { geometryWGSL } from './geometry.js'
import { boundsOf as plantBounds, firstKind, plantDistance, plants, plantWGSL } from './plants.js'

export const paperMM = 250
export const toolSlots = 12, toolFloats = 20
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
]

export const shapes = outlines.map(s => {
  const [a, b, c, d] = s.bounds
  return { ...s, reach: Math.max(Math.hypot(a, b), Math.hypot(c, d), Math.hypot(a, d), Math.hypot(c, b)) }
})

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
  return kind >= firstKind ? plantDistance(kind, x, y) : 1e3
}

const n = v => { const s = String(v); return /[.e]/.test(s) ? s : s + '.0' }
// Whoever includes this supplies toolAt(i), reading from its own buffer.
// And plantEdge, plantSoft and plantSmp, see plants.js.
export const opticsWGSL = geometryWGSL + plantWGSL + /* wgsl */`
const PI = 3.14159265;
struct Tool { a: vec4f, b: vec4f, c: vec4f, d: vec4f, e: vec4f }  // start xyz+scale, cos sin thickness kind, end… , in the beam, reach, how endless at start and end
// The tools stay in the storage buffer. Copying them into a local for each
// pixel, to index them there, cost more than all the shading together.
struct Pose {
  pose: vec4f,    // paper x, y, angle, tilt
  corners: vec4f, // curl at each corner
  lens: vec4f,    // height, image width, height of the focal plane, aperture radius
  light: vec4f,   // gain, seconds, beam strength on screen, colour
  goal: vec4f,    // paper at the end of the step
  pivot: vec4f,   // edge or corner lifted by the tilt; z: whether the sheet is bent
  edges: vec4f,
  goalCorners: vec4f, goalEdges: vec4f,
  goalLens: vec4f, // the optics also move; pivot.w is their gain at the end
}
struct Frame { pose: Pose, tools: array<Tool,${toolSlots}> }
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
  return blade(kind,p/scale)*scale;
}
// Light lost in a gradient which is dark on the far side: an even S from none
// to all. The blur of the lens, and the way it moves, lengthen it as much as
// they would spread any edge.
fn gradient(y: f32, scale: f32, radius: f32, way: f32) -> f32 {
  let w = ${n(ramp)}*scale; return 1.0-smoothstep(-.5,.5,y/sqrt(w*w+5.0*radius*radius+1.667*way*way));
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
fn boundsOf(kind: i32) -> vec4f { return array<vec4f,${shapes.length + 1}>(vec4f(0),${shapes.map(s => `vec4f(${s.bounds.map(n)})`).join(',')})[kind]; }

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
  let kind = i32(t.b.w); let up = plantLayers(kind); var light = 1.0;
  if (grain > .001) {
    let h = (t.a.z+up.y*t.a.w-p.z)/(lamp.z-p.z); if (h < 1e-5) { return 1.0; }
    let q = p.xy+(lamp.xy-p.xy)*h-t.a.xy; let radius = max(grain,size*h); let reach = t.d.w*t.a.w+radius;
    if (dot(q,q) > reach*reach) { return 1.0; }
    return plantGlance(kind,vec2f(t.b.x*q.x+t.b.y*q.y,t.b.x*q.y-t.b.y*q.x)/t.a.w,radius/t.a.w);
  }
  for (var layer=0; layer<3; layer++) {
    let h0 = (t.a.z+up[layer]*t.a.w-p.z)/(lamp.z-p.z); let h1 = (t.c.z+up[layer]*t.c.w-e.z)/(then.z-e.z);
    if (h0 < 1e-5 && h1 < 1e-5) { continue; }
    let q0 = p.xy+(lamp.xy-p.xy)*h0-t.a.xy; let q1 = e.xy+(then.xy-e.xy)*h1-t.c.xy;
    let radius = max(grain,.5*(size*max(h0,0.0)+thenSize*max(h1,0.0)));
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
  for (var i=0; i<${toolSlots}; i++) {
    if (i == skip) { continue; }
    let t = toolAt(i); let kind = i32(t.b.w);
    if (kind == 0 || (beam && t.d.z == 0.0)) { continue; }
    var blocked = 0.0;
    let size0 = extent(kind,t.a.w); let size1 = extent(kind,t.c.w);
    let more = select(vec2f(0),t.e.xy*9.0,beam);
    if (kind >= ${firstKind}) {
      light *= throughPlant(p,e,lamp,size,then,thenSize,grain,t); continue;
    }
    // Printing light meets both faces. For the room light, on screen only, one
    // layer through the middle is enough.
    for (var side=0; side<select(1,2,beam); side++) {
      let rise = select(.5,f32(side),beam)*t.b.z;
      let h0 = (t.a.z+rise-p.z)/(lamp.z-p.z); let h1 = (t.c.z+rise-e.z)/(then.z-e.z);
      if (h0 < 1e-5 && h1 < 1e-5) { continue; }
      let q0 = p.xy+(lamp.xy-p.xy)*h0-t.a.xy; let q1 = e.xy+(then.xy-e.xy)*h1-t.c.xy;
      let radius = max(grain,.5*(size*max(h0,0.0)+thenSize*max(h1,0.0)));
      let reach = t.d.w*max(size0,size1)+radius+distance(q0,q1);
      if (more.x+more.y == 0.0 && min(dot(q0,q0),dot(q1,q1)) > reach*reach) { continue; }
      let r0 = vec2f(t.b.x*q0.x+t.b.y*q0.y,t.b.x*q0.y-t.b.y*q0.x);
      let r1 = vec2f(t.d.x*q1.x+t.d.y*q1.y,t.d.x*q1.y-t.d.y*q1.x);
      var share = sweep(cut(kind,r0,t.a.w,more.x),cut(kind,r1,t.c.w,more.y),radius);
      if (kind == 8) { share *= gradient(.5*(r0.y+r1.y),.5*(t.a.w+t.c.w),radius,r1.y-r0.y); }
      if (kind == 3) { let k = .05*t.a.w/radius; share = min(share,k*k); }
      if (kind == 3 || kind == 4) {
        // A rod thinner than the penumbra hides only its own width.
        let e0 = wire(kind,r0/t.a.w)*t.a.w; let e1 = wire(kind,r1/t.c.w)*t.c.w; let w = .0036*t.a.w;
        share = max(share,sweep(e0,e1,radius)-sweep(e0+w,e1+w,radius));
      }
      blocked = max(blocked,share);
    }
    light *= 1.0-blocked;
  }
  return light;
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
fn image(p: vec3f, normal: vec3f, aspect: f32, f: ptr<function,Pose>) -> Ray {
  let l = (*f).lens; let drop = l.x-p.z;
  let onFocus = p.xy*(l.x-l.z)/drop;
  let onEasel = p.xy*l.x/drop;
  let uv = onEasel*vec2f(1.0,aspect)/l.y+.5;
  // A cone from the aperture converges at the focal plane.
  // Diffraction widens every point: 0.42 × 550 nm × the working f-number, here
  // as a disc of the same deviation.
  let cone = l.w*abs(p.z-l.z)/max(.05,l.x-l.z)*l.x/drop/l.y;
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
export function enlarger(frameMM, zoom, focus, fnumber) {
  const focal = nominal * frameMM / (frameMM + paperMM)
  const magnification = zoom * paperMM / frameMM
  const height = focal * (1 + magnification)
  const reference = (1 + paperMM / frameMM) / (1 + magnification)
  return {
    focal, magnification, height: height / paperMM,
    focalPlane: focus * 60 / paperMM,
    aperture: focal / fnumber / 2 / paperMM,
    gain: (8 / fnumber) ** 2 * reference ** 2,
  }
}
export const poseFloats = 40
export const frameFloats = poseFloats + toolSlots * toolFloats

// Does a tool's oriented outline box overlap a centred w × h half-size rectangle?
export function overlaps(tool, shape, w, h) {
  const c = Math.cos(tool.angle), s = Math.sin(tool.angle), [x0, y0, x1, y1] = shape.bounds, size = extent(shape.kind, tool.scale)
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) =>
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
  if (shape.endless && tool.spread > 0) return true
  const k = 1 - tool.z / lens.height, pad = lens.aperture * tool.z / lens.height + .01
  return overlaps(tool, shape, zoom / 2 * k + pad, zoom / 2 / aspect * k + pad)
}
