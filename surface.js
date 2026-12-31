// The surface of a finished print: its curl, its fine relief and its gloss.
import { grainWGSL } from './grain.js'

// A resin coated sheet. It never lies quite flat, its gelatin surface has a
// faint relief, and it mirrors soft lights around the room. Seen straight on
// nothing is reflected, so the colours are exactly those of the print.
export const warpHeight = (x, y) => .034 * x * x + .012 * y * y + .010 * x * y + .0035 * Math.sin(x * 4.1 + y * 2.3)
export const warpSlope = (x, y) => [.068 * x + .010 * y + .01435 * Math.cos(x * 4.1 + y * 2.3), .024 * y + .010 * x + .00805 * Math.cos(x * 4.1 + y * 2.3)]
// The numbers of Look. x, y: the spot from the middle of the sheet. eye: from
// there to the eye. right, down: the sides of the sheet in the room.
// Turn a point of the room into the frame of a sheet which lies turned by angle.
export const onto = (x, y, angle) => [Math.cos(angle) * x + Math.sin(angle) * y, Math.cos(angle) * y - Math.sin(angle) * x]
export const axes = angle => ({ right: [Math.cos(angle), Math.sin(angle), 0], down: [-Math.sin(angle), Math.cos(angle), 0] })
export const lookFloats = 20
export function lookAt({ x, y, eye, distance, aspect, slope = [0, 0], right = [1, 0, 0], down = [0, 1, 0] }) {
  const um = [(x + .5) * 250000, (y + .5 / aspect) * 250000], whole = um.map(Math.floor), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const up = [right[1] * down[2] - right[2] * down[1], right[2] * down[0] - right[0] * down[2], right[0] * down[1] - right[1] * down[0]]
  return [dot(eye, right), dot(eye, down), dot(eye, up), distance, x, y, ...slope, ...whole, ...um.map((v, i) => v - whole[i]), ...right, 0, ...down, 0]
}
// The relief, as [cell in mm, height in µm]. Random heights on a lattice, joined
// smoothly. Orange peel of glossy resin coated paper is .13 to .44 µm (Ra) from
// .3 to 6.35 mm (US 6,364,997 B1). Below .8 mm the measured one is an Ilford
// Glossy: .8 to 1 µm (Sq) down to 80 µm, .15 to .22 finer than that (Ravines and
// others, 2011). That is baryta paper. Resin is smoother, so half of it is used
// for the waves. Dry gelatin alone is smooth to 1.5 to 3.4 nm (Ra), and to 64 with
// drops of oil in it, as here. So the last two are 16 and 4 nm (Sq).
export const reliefSizes = [[14, 40], [.8, .9], [.2, 1.2], [.07, 1.1], [.02, .8], [.006, .17], [.002, .05], [.0007, .012]]
export const closeUp = .05 // paper widths; nearer than this the sheet is as good as flat

export const surfaceWGSL = grainWGSL + /* wgsl */`
// Height of the resting sheet and its slope in x and y. As in warpHeight.
fn warp(p: vec2f) -> vec3f {
  return vec3f(.034*p.x*p.x+.012*p.y*p.y+.010*p.x*p.y+.0035*sin(p.x*4.1+p.y*2.3),
    .068*p.x+.010*p.y+.01435*cos(p.x*4.1+p.y*2.3),.024*p.y+.010*p.x+.00805*cos(p.x*4.1+p.y*2.3));
}
// From the sheet to the room and back, for a sheet which lies turned about its
// middle. way: cosine and sine.
fn turned(p: vec2f, way: vec2f) -> vec2f { return vec2f(way.x*p.x-way.y*p.y,way.y*p.x+way.x*p.y); }
fn unturned(p: vec2f, way: vec2f) -> vec2f { return vec2f(way.x*p.x+way.y*p.y,way.x*p.y-way.y*p.x); }
// Near the paper the numbers of the whole sheet are too coarse. There the place
// is found from the spot in the middle of the view.
struct Look { eye: vec4f, spot: vec4f, origin: vec4f, right: vec4f, down: vec4f } // from that spot, distance | x y, slopes | whole and part of its µm | its axes
struct Meeting { at: vec2f, slope: vec2f, away: f32, place: Place }
fn placeOf(at: vec2f, aspect: f32) -> Place { let um = (at+vec2f(.5,.5/aspect))*250000.0; let whole = floor(um); return Place(vec2i(whole),um-whole); }
fn resting(eye: vec3f, sight: vec3f, look: Look, aspect: f32) -> Meeting {
  if (look.eye.w < ${closeUp}) {
    let ray = vec3f(dot(sight,look.right.xyz),dot(sight,look.down.xyz),dot(sight,cross(look.right.xyz,look.down.xyz)));
    let g = look.spot.zw; let t = max(0.0,(look.eye.z-dot(g,look.eye.xy))/max(1e-4,dot(g,ray.xy)-ray.z));
    let off = look.eye.xy+ray.xy*t;
    return Meeting(look.spot.xy+off,g,t,moved(Place(vec2i(look.origin.xy),look.origin.zw),off*250000.0));
  }
  let e = vec3f(dot(eye,look.right.xyz),dot(eye,look.down.xyz),eye.z); let ray = vec3f(dot(sight,look.right.xyz),dot(sight,look.down.xyz),sight.z);
  let hit = meet(e,ray); return Meeting(hit.xy,warp(hit.xy).yz,hit.w,placeOf(hit.xy,aspect));
}
// Where a line of sight meets it: position and distance.
fn meet(eye: vec3f, ray: vec3f) -> vec4f {
  var t = eye.z/max(1e-6,-ray.z);
  for (var i=0; i<4; i++) {
    let p = eye+ray*t; let w = warp(p.xy); let fall = min(-1e-3,ray.z-dot(w.yz,ray.xy));
    t = max(0.0,t-(p.z-w.x)/fall);
  }
  return vec4f(eye+ray*t,t);
}
// Cell and place in it, for cells of whole µm, or of .7.
fn closely(q: Place, um: f32) -> Cell { if (um < 1.0) { return lattice(q,10,7); } return lattice(q,1,i32(um)); }
// Slopes of random heights, -1 to 1, joined without creases over a lattice.
fn slopes(i: vec2i, f: vec2f, layer: u32) -> vec2f {
  let a = .5*(1.0-f)*(1.0-f); let c = .5*f*f; let b = 1.0-a-c; let da = f-1.0; let db = 1.0-2.0*f;
  let x = array<f32,3>(a.x,b.x,c.x); let y = array<f32,3>(a.y,b.y,c.y); let dx = array<f32,3>(da.x,db.x,f.x); let dy = array<f32,3>(da.y,db.y,f.y);
  var total = vec2f(0);
  for (var v=0; v<3; v++) { for (var u=0; u<3; u++) { total += speck(i+vec2i(u,v),layer).x*2.0*vec2f(dx[u]*y[v],x[u]*dy[v]); } }
  return total;
}
// Fibres of the paper, felted in every direction. They lie under a white coat of
// plastic which fills nearly all of it, so only a trace of them reaches the
// surface. The picture floats above, in clear gelatin. Height in µm, as slopes.
// They are .4 to .58 mm long (US 6,364,997 B1).
fn fibres(mm: vec2f) -> vec2f {
  let p = mm/.3; let i = vec2i(floor(p)); let f = fract(p); var total = vec2f(0);
  for (var v=-1; v<=1; v++) { for (var u=-1; u<=1; u++) { for (var k=0u; k<3u; k++) {
    let r = speck(i+vec2i(u,v),40u+k); let a = r.z*6.2831853; let along = vec2f(cos(a),sin(a));
    let d = (vec2f(f32(u),f32(v))+r.xy-f)*.3; let s = dot(d,along); let bend = (r.w-.5)*1.6*s*s;
    let t = dot(d,vec2f(-along.y,along.x))+bend; let wide = .026+.016*r.w; let e = exp(-.5*t*t/(wide*wide))*pow(saturate(1.0-s*s/.075),2.0);
    total += vec2f(-along.y,along.x)*t/(wide*wide)*e;
  }}}
  return total*.001;
}
// Relief at a place, as slopes. foot: size of a screen pixel, mm. z is the part
// too fine for this pixel, which makes the reflection softer instead.
fn relief(q: Place, mm: vec2f, foot: f32) -> vec3f {
  var total = vec2f(0); var lost = 0.0;
  let sizes = array<vec2f,${reliefSizes.length}>(${reliefSizes.map(([mm, um]) => `vec2f(${(mm * 1000).toFixed(1)},${(um / mm / 1000).toFixed(6)})`).join(',')});
  for (var i=0; i<${reliefSizes.length}; i++) {
    let um = sizes[i].x; let tilt = sizes[i].y; let seen = 1.0-smoothstep(.2,.6,foot*1000.0/um);
    if (seen > 0.0) { let cell = closely(q,um); total += slopes(cell.index,cell.part,20u+u32(i))*tilt*seen; }
    lost += .36*tilt*tilt*(1.0-seen*seen);
  }
  let near = 1.0-smoothstep(.008,.03,foot); let felt = .15;
  if (near > 0.0) { total += fibres(mm)*felt*near; }
  return vec3f(total,lost);
}
fn panel(r: vec3f, toward: vec3f, size: vec2f, blur: f32) -> f32 {
  let l = normalize(toward); let x = normalize(cross(vec3f(0,0,1),l)); let y = cross(l,x);
  let z = dot(r,l); if (z < .08) { return 0.0; }
  let p = vec2f(dot(r,x),dot(r,y))/z; let q = abs(p)-size; let b = vec2f(blur);
  let edge = smoothstep(b,-b,q);
  return edge.x*edge.y*(.8+.2*clamp(p.y/size.y,-1.0,1.0));
}
// x right, y toward you, z off the paper. A window behind the sheet, a narrow
// light at the right, and pale walls.
fn room(r: vec3f, blur: f32) -> vec3f {
  return vec3f(1.0,.975,.94)*panel(r,vec3f(-.34,-1.15,.9),vec2f(.17,.36),blur+.045)*6.4
    +vec3f(.90,.95,1.0)*panel(r,vec3f(1.2,-.12,.75),vec2f(.70,.12),blur+.036)*4.2
    +vec3f(1.0,.98,.95)*panel(r,vec3f(-1.2,.1,.75),vec2f(.55,.34),blur)*.8
    +vec3f(1.0,.98,.95)*panel(r,vec3f(.1,1.2,.8),vec2f(.7,.30),blur)*.8+.022;
}
// The lights stand in the room, so the slopes are turned there first.
// facing: how squarely the viewer as a whole looks at the sheet, up to 1.
fn finish(print: vec3f, view: vec3f, lean: vec2f, q: Place, mm: vec2f, foot: f32, facing: f32, way: vec2f) -> vec3f {
  let slope = turned(lean,way);
  // Light from the window rakes over the skin of the paper. This only moves
  // tones about their mean, so it stays when the sheet is seen straight on.
  // Under the magnifier the light comes in lower, as in a microscope which has
  // to show the skin of a clear layer: otherwise it could hardly be seen.
  let low = 1.0-smoothstep(.0004,.004,foot);
  // The grain has its share in the surface: see BUMPS.
  var g = relief(q,mm,foot)+vec3f(BUMPS,0); g = vec3f(turned(g.xy,way),g.z); let rake = dot(g.xy,vec2f(.35,1.25)); let skin = max(.3,1.0+rake*mix(1.0,4.5,low));
  let k = smoothstep(.012,.13,1.0-facing); if (k <= 0.0) { return print*skin; }
  let n = normalize(vec3f(-slope-g.xy,1)); let body = normalize(vec3f(-slope-g.xy*.4,1));
  let c = max(0.0,dot(n,view)); let mirror = .042+.958*pow(1.0-c,5.0);
  // The clear gelatin on top mirrors sharply, the baryta under it glows.
  let sharp = room(reflect(-view,n),.018+.7*sqrt(g.z)); let silk = room(reflect(-view,body),.62);
  // The finest relief spreads a little of the reflection around it.
  let haze = room(reflect(-view,body),.24);
  let shine = (sharp*.62+haze*.32+silk*.38)*mirror*mix(1.0,skin,low);
  let light = 1.0+(dot(normalize(vec3f(-slope,1)),normalize(vec3f(-.2,-.75,1.0)))-.8)*.9;
  let under = print*skin*mix(1.0,light*.93*(1.0-mirror*.8),k);
  return 1.0-(1.0-min(under,vec3f(1)))*exp(-shine*k);
}
`
