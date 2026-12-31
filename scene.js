// The darkroom bench in 3D. It shares the lens, paper and tool geometry with
// the exposure, so shadows, focus and falloff on screen are the ones printed.
// World units are paper widths: x right, y toward you, z up.
import { celKind, frameFloats, gelKind, opticsWGSL, shapes } from './optics.js'
import { firstKind } from './plants.js'
import { celMany, celWGSL } from './gels.js'
import { packFrame } from './engine.js'
import { bathWGSL, Sheet } from './bath.js'
import { axes, closeUp, lookAt, onto, surfaceWGSL, warpHeight, warpSlope } from './surface.js'
import { cloudSigma, grainFloats, packGrain, silverSigma, usualGrain } from './grain.js'

const grid = 80, head = 76 // floats before the frame
const common = opticsWGSL + bathWGSL + surfaceWGSL + /* wgsl */`
fn grainAt(i: u32) -> vec4f { return magnify[i]; }
struct Scene {
  eye: vec4f, right: vec4f, up: vec4f, forward: vec4f, // w: pixel angle, fx, fy, shift x
  room: vec4f,   // enlarger lamp, safelight, white light, time
  look: vec4f,   // paper mode, tray, projector exposure, print aspect
  extra: vec4f,  // ripple, colour, head visibility, selected tool
  carry: Carry,  // the sheet in the trays
  more: vec4f,   // near plane, canvas width and height, gap under the sheet
  close: Look,    // the sheet, seen from close by
  film: vec4f,   // of the negative: width and height, a pixel, a cloud, in µm
  noise: vec4f,  // its grain, in three layers and in silver
  frame: Frame,
}
@group(0) @binding(0) var<storage,read> scene: Scene;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var glow: texture_2d<f32>;
@group(0) @binding(3) var proof: texture_2d<f32>;
@group(0) @binding(4) var print: texture_2d<f32>;
@group(0) @binding(5) var fine: sampler;
@group(0) @binding(6) var<storage,read> magnify: array<vec4f>;
@group(0) @binding(7) var plantEdge: texture_2d_array<f32>;
@group(0) @binding(8) var plantSoft: texture_2d_array<f32>;
@group(0) @binding(9) var plantSmp: sampler;
${celWGSL(10)}
fn celSheet(id: i32) -> Cel { return scene.frame.cels[id]; }
fn toolAt(i: i32) -> Tool { return scene.frame.tools[i]; }
fn toolCount() -> i32 { return i32(scene.frame.pose.film.y); }
const FAR = 40.0;
const CLOSE = ${closeUp};
fn clip(p: vec3f) -> vec4f {
  let NEAR = scene.more.x;
  let q = p-scene.eye.xyz; let z = dot(q,scene.forward.xyz);
  return vec4f(dot(q,scene.right.xyz)*scene.right.w+scene.forward.w*z,dot(q,scene.up.xyz)*scene.up.w,(z*FAR-NEAR*FAR)/(FAR-NEAR),z);
}
fn viewRay(ndc: vec2f) -> vec3f {
  return normalize(scene.forward.xyz+scene.right.xyz*(ndc.x-scene.forward.w)/scene.right.w+scene.up.xyz*ndc.y/scene.up.w);
}
fn hash2(p: vec2f) -> f32 { let q = fract(p*vec2f(.1031,.1030)); let r = q+dot(q,q.yx+33.33); return fract((r.x+r.y)*r.x*7.31); }
fn soft(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f*f*(3.0-2.0*f);
  return mix(mix(hash2(i),hash2(i+vec2f(1,0)),u.x),mix(hash2(i+vec2f(0,1)),hash2(i+vec2f(1,1)),u.x),u.y);
}
fn dither(p: vec2f) -> f32 { return fract(52.9829189*fract(dot(p,vec2f(.06711056,.00583715)))); }
const SAFE = vec3f(1.0,.075,.022);
const TUNGSTEN = vec3f(1.0,.80,.55);

// Eyes adapt to the lamp: part of the orange cast and the overall level are
// discounted. This changes the view only, never the exposure.
fn seen(g: vec4f) -> vec3f { let e = eyes(); return max(g.rgb,vec3f(0))*e.rgb+g.a*TUNGSTEN*e.a; }
fn eyes() -> vec4f {
  let mean = textureSampleLevel(glow,smp,vec2f(.5),20.0);
  if (scene.extra.y < .5) { return vec4f(0,0,0,.62/max(1e-4,mean.a)); }
  let y = max(1e-5,dot(mean.rgb,vec3f(.2126,.7152,.0722)));
  let tone = pow(vec3f(y)/max(mean.rgb,vec3f(y*.04)),vec3f(.62));
  return vec4f(tone*.62/y,0);
}
// Projected negative arriving at a surface, blurred by its own height.
fn projected(p: vec3f, n: vec3f, f: ptr<function,Pose>, skip: i32, taps: i32) -> vec3f {
  let lamp = scene.room.x;
  if (lamp < .002 || p.z > (*f).lens.x-.15) { return vec3f(0); }
  let ray = image(p,n,f);
  let foot = distance(p,scene.eye.xyz)*scene.eye.w*f32(textureDimensions(glow).x)/(*f).lens.y;
  var g = throughLens(glow,smp,ray.uv,ray.radius,foot,taps,0.0);
  // Close up, the grain of the film stands on the easel as sharp as the lens
  // projects it. The paper gets the same grain.
  let film = scene.film; let small = distance(p,scene.eye.xyz)*scene.eye.w*film.x/(*f).lens.y;
  if (small < max(film.z*1.6,film.w*2.4) && skip < 0 && all(ray.uv > vec2f(0)) && all(ray.uv < vec2f(1))) {
    let spread = ray.radius*film.x*.5;
    let n = clouds(ray.uv*film.xy,film.z,film.w,spread*spread+.2*small*small,u32(scene.more.w)*4096u+1u);
    g *= exp(-2.302585*vec4f(n,n.x)*scene.noise);
    // A negative is low in contrast, and its grain faint. As you look for it,
    // it is shown with the contrast which the paper will give it. Coarser grain
    // needs less help.
    let times = max(1.0,film.w/select(${silverSigma},${cloudSigma},scene.extra.y > .5));
    let grain = max(film.w,2.0); let near = (1.0-smoothstep(.8,2.4,small/grain))/(1.0+pow(spread/(2.0*grain),2.0));
    let around = max(vec4f(1e-5),textureSampleLevel(glow,smp,ray.uv,log2(max(2.0,14.0*grain/film.z))));
    g *= pow(clamp(g/around,vec4f(.05),vec4f(20)),vec4f(1.6*near/pow(times,1.5)));
  }
  let l = vec3f(0,0,(*f).lens.x); let size = (*f).lens.w;
  return stained(seen(g),colourBetween(p,p,l,size,l,size,.0004,skip,true))*ray.gain*lamp*scene.look.z*visibleAlong(p,p,l,size,.0004,f,skip,true);
}
fn ambient(p: vec3f, n: vec3f, f: ptr<function,Pose>, skip: i32) -> vec3f {
  let s = vec3f(-1.5,-1.3,2.1); let toward = normalize(s-p);
  let d2 = dot(s-p,s-p)/8.9;
  let red = SAFE*scene.room.y*(max(0.0,dot(n,toward))*visible(p,s,.42,.002,f,skip)*colourBetween(p,p,s,.42,s,.42,.002,skip,false).r/d2+.16*(.6+.4*n.z));
  var white = vec3f(0);
  if (scene.room.z > .001) {
    let w = vec3f(.5,-1.1,3.4);
    white = vec3f(1.0,.985,.96)*scene.room.z*(.62*max(0.0,dot(n,normalize(w-p)))*visible(p,w,.7,.002,f,skip)*stained(vec3f(1),colourBetween(p,p,w,.7,w,.7,.002,skip,false))+.4);
  }
  return red+white;
}
fn paperShape(p: vec2f, f: ptr<function,Pose>) -> f32 {
  let c = cos((*f).pose.z); let s = sin((*f).pose.z); let q = p-(*f).pose.xy;
  return box2(vec2f(c*q.x+s*q.y,c*q.y-s*q.x),vec2f(.5,.5/scene.look.w),.002);
}
// Shadow of the sheet in the air or under the surface, for the red lamp.
fn sheetShadow(p: vec2f) -> f32 {
  let c = scene.carry; let e = c.hold.xy; let g = vec2f(-e.y,e.x); let s = vec3f(-1.5,-1.3,2.1);
  let all = hang(2.0*c.tray.x,c).x; var z = max(0.0,c.at.w)*.6; var d = 1.0;
  for (var i=0; i<3; i++) {
    let q = p+(s.xy-p)*z/s.z-c.at.xy; let cs = cos(c.at.z); let sn = sin(c.at.z);
    let l = vec2f(cs*q.x+sn*q.y,cs*q.y-sn*q.x); let way = -dot(l,e)/all*2.0*c.tray.x;
    d = box2((c.tray.x-way)*e+dot(l,g)*g,c.way.zw,.002);
    z = max(0.0,hang(clamp(way,0.0,2.0*c.tray.x),c).y);
  }
  let blur = .006+.2*z;
  return mix(.45*exp(-max(d,0.0)/.016),.8*smoothstep(blur,-blur,d),smoothstep(0.0,.05,z));
}
fn ripple(p: vec2f) -> vec2f {
  let t = scene.room.w; var g = vec2f(0);
  for (var i=0; i<5; i++) {
    let k = f32(i); let a = k*2.4+.6; let d = vec2f(cos(a),sin(a)); let w = 7.0+k*5.3;
    g += d*cos(dot(p,d)*w+t*(1.1+k*.37)+sin(dot(p,d.yx)*3.1+t*.4)*1.3)/(1.0+k*.55);
  }
  return g*scene.extra.x;
}
`
const roomCode = common + /* wgsl */`
struct V { @builtin(position) at: vec4f, @location(0) ndc: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let q = vec2f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0); return V(vec4f(q,1,1),q);
}
struct Out { @location(0) colour: vec4f, @builtin(frag_depth) depth: f32 }
@fragment fn fs(v: V) -> Out {
  var f = scene.frame.pose;
  let ray = viewRay(v.ndc);
  let t = -scene.eye.z/min(ray.z,-1e-5);
  let p = scene.eye.xyz+ray*t;
  var colour = vec3f(0); var depth = .99999;
  // Wall falling into darkness behind the bench.
  let wall = max(0.0,1.0-abs(v.ndc.y-.4)*.8);
  colour = (SAFE*scene.room.y*.012+vec3f(scene.room.z*.05))*wall;
  let board = box2(p.xy-vec2f(0,.02),vec2f(1.22,.93),.02)+scene.look.y*9.0;
  let px = t*scene.eye.w;
  if (ray.z < 0.0 && t < FAR*.9) {
    // Slightly behind the true surface, so a sheet lying on it always wins.
    let c = clip(p+ray*.02); depth = c.z/c.w;
    let up = vec3f(0,0,1);
    let tray = scene.look.y;
    // Bench top, then the matt black baseboard with a scribed scale.
    let grainy = soft(p.xy*vec2f(9.0,160.0))*.5+soft(p.xy*vec2f(23.0,420.0))*.5;
    let bench = vec3f(.030,.028,.026)*(.75+.5*grainy);
    var base = vec3f(.060,.060,.062)*(.94+.12*soft(p.xy*380.0));
    let mm = p.xy*250.0;
    let line = min(abs(fract(mm/10.0+.5)-.5)*10.0,vec2f(5));
    let major = min(abs(fract(mm/50.0+.5)-.5)*50.0,vec2f(25));
    let ink = max(.16*max(1.0-smoothstep(0.0,.18+px*250.0,line.x),1.0-smoothstep(0.0,.18+px*250.0,line.y)),
                  max(1.0-smoothstep(0.0,.22+px*250.0,major.x),1.0-smoothstep(0.0,.22+px*250.0,major.y)));
    base += vec3f(.055)*ink*(1.0-smoothstep(.004,.012,px));
    var albedo = mix(base,bench,smoothstep(-px,px,board));
    let paper = paperShape(p.xy,&f);
    let lift = max(f.pose.w,max(max(max(f.corners.x,f.corners.y),max(f.corners.z,f.corners.w)),max(max(f.edges.x,f.edges.y),max(f.edges.z,f.edges.w))));
    var shade = 1.0-.55*exp(-max(paper,0.0)/(.007+.03*lift))*(1.0-tray);
    shade *= 1.0-.5*exp(-max(board,0.0)/.03)*step(0.0,board);
    // The sheet stops the lamp over its whole footprint, even when lifted.
    let lit = select(0.0,1.0,board < 0.0)*smoothstep(-.001,.002,paper);
    let around = ambient(p,up,&f,-1);
    var light = around*shade+projected(p,up,&f,-1,14)*lit;
    colour = albedo*light;
    // Board edge catches a little safelight.
    colour += around*.05*exp(-pow((board+.004)/.003,2.0));
    if (tray > .001) {
      let under = sheetShadow(p.xy); colour *= 1.0-under;
      for (var i=0; i<2; i++) {
      let at = p.xy-vec2f(f32(i)*scene.carry.tray.z,0);
      let half = scene.carry.way.zw+.085;
      let d = box2(at,half,.06);
      if (d > .35) { continue; }
      let g = vec2f(box2(at+vec2f(.002,0),half,.06)-d,box2(at+vec2f(0,.002),half,.06)-d)/.002;
      let rim = smoothstep(.052,.047,d)*smoothstep(-.012,-.006,d);
      let profile = clamp((d+.008)/.056,0.0,1.0);
      let normal = normalize(vec3f(g*mix(-1.6,1.8,smoothstep(.35,.75,profile)),1.0));
      // The stop bath stands in a darker tray.
      let enamel = vec3f(.34,.335,.32)*select(1.0,.62,i == 1);
      let wave = ripple(p.xy*1.0+f32(i)*3.7);
      var body = enamel*around*(1.0+.5*(wave.x+wave.y))*(.7+.3*smoothstep(0.0,-.05,d));
      body *= 1.0-under;
      let s = normalize(vec3f(-1.5,-1.3,2.1)-p); let h = normalize(s-ray);
      body += SAFE*scene.room.y*pow(max(0.0,dot(normalize(vec3f(wave*.55,1)),h)),420.0)*1.3;
      let edge = enamel*1.15*(1.0-under)*ambient(p,normal,&f,-1)+SAFE*scene.room.y*pow(max(0.0,dot(normal,h)),60.0)*.55;
      let inside = mix(body,edge,rim);
      let drop = 1.0-.6*exp(-max(d-.05,0.0)/.05);
      colour = mix(colour,select(colour*drop,inside,d < .05),tray);
      }
    }
  }
  return Out(vec4f(colour,1),depth);
}`

const paperCode = common + /* wgsl */`
struct V { @builtin(position) at: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) n: vec3f }
@vertex fn vs(@builtin(vertex_index) id: u32) -> V {
  let corner = array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(0,1),vec2f(0,1),vec2f(1,0),vec2f(1,1))[id%6u];
  let cell = id/6u; let uv = (vec2f(f32(cell%${grid}u),f32(cell/${grid}u))+corner)/${grid}.0;
  if (scene.look.x > .5 && scene.close.eye.w < CLOSE) {
    // The sheet fills the view. The fragments find their own place on it.
    let q = vec2f(f32(id&1u)*4.0-1.0,f32(id>>1u)*4.0-1.0);
    return V(select(vec4f(2,2,2,1),vec4f(q,.5,1),id < 3u),q,vec3f(0),vec3f(0,0,1));
  }
  let gap = .0012*min(1.0,scene.close.eye.w);
  if (scene.look.x > .5 && scene.look.x < 1.5) {
    // Refraction makes what is under the surface look shallow.
    let c = carried(uv,scene.carry); let p = c[0];
    return V(clip(vec3f(p.xy,max(p.z,-.0015)+gap)),uv,p,c[1]);
  }
  var f = scene.frame.pose; var p = onBoard(uv,scene.look.w,&f);
  if (scene.look.x > 1.5) { p.z = warp(unturned(p.xy,vec2f(cos(f.pose.z),sin(f.pose.z)))).x; }
  return V(clip(p.xyz+vec3f(0,0,gap)),uv,p.xyz,vec3f(0,0,1));
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  var f = scene.frame.pose; let aspect = scene.look.w;
  let mode = scene.look.x; let wet = mode > .5 && mode < 1.5;
  var n = v.n; if (!wet) { n = paperNormal(v.uv,aspect,&f); }
  var dx = dpdx(v.uv); var dy = dpdy(v.uv); var p = v.p; var uv = v.uv;
  let ray = viewRay(vec2f(v.at.x/scene.more.y*2.0-1.0,1.0-v.at.y/scene.more.z*2.0));
  // Interpolated coordinates are too coarse for a magnifier. Meet the line of
  // sight with the sheet instead.
  if (mode < .5 && f.pivot.z == 0.0 && f.pose.w == 0.0) { p = scene.eye.xyz-ray*(scene.eye.z/min(-1e-4,ray.z)); p.z = 0.0; }
  var spot = Meeting((uv-.5)*vec2f(1.0,1.0/aspect),vec2f(0),distance(scene.eye.xyz,p),Place(vec2i(0),vec2f(0)));
  spot.place = placeOf(spot.at,aspect);
  let close = mode > .5 && scene.close.eye.w < CLOSE;
  if (close || mode > 1.5) { spot = resting(scene.eye.xyz,ray,scene.close,aspect); }
  let foot = spot.away*scene.eye.w;
  if (close) {
    if (any(abs(spot.at) > vec2f(.5,.5/aspect))) { discard; }
    uv = spot.at*vec2f(1.0,aspect)+.5; p = scene.eye.xyz+ray*spot.away;
    let along = normalize(vec2f(dot(ray.xy,scene.close.right.xy),dot(ray.xy,scene.close.down.xy))+vec2f(1e-6,0)); let shape = vec2f(1.0,aspect);
    dx = along*foot/max(.08,-ray.z)*shape; dy = vec2f(-along.y,along.x)*foot*shape;
  }
  let view = -ray;
  let tooth = soft(v.uv*vec2f(1.0,1.0/aspect)*900.0)-.5;
  let near = 1.0-smoothstep(.0004,.0022,length(dx));
  if (dot(n,view) < 0.0) { return vec4f(vec3f(.62,.61,.58)*ambient(p,-n,&f,-1)*.8,1); }
  let light = ambient(p,n,&f,-1);
  if (mode < .5) {
    // White side of undeveloped paper.
    let sheet = vec3f(.90,.885,.85)*(1.0+tooth*.05*near);
    return vec4f(sheet*(light+projected(p,n,&f,-1,28)),1);
  }
  if (mode < 1.5) {
    var wave = ripple(p.xy);
    let under = select(smoothstep(.003,-.004,p.z+(wave.x+wave.y)*.012),1.0,close); wave *= under;
    // A magnifier rests on the water and calms it.
    let sway = wave*.0022*min(1.0,spot.away/.3);
    let q = clamp(uv+sway*vec2f(1,aspect),vec2f(0),vec2f(1));
    var s = textureSampleGrad(proof,fine,q,dx,dy);
    // The finished print, or a piece of it developed in full detail.
    if (mode > 1.2) { s = textureSampleGrad(print,fine,q,dx,dy); }
    else if (mode > 1.1) { s = textureSampleLevel(print,fine,q,0.0); }
    // Red light sees the cyan dye, so the grain of that layer.
    if (mode > 1.1) { s.a *= magnified(s.rgb,q,moved(spot.place,sway*250000.0),foot*250000.0).r/clamp(s.r,.0005,1.0); }
    let sun = normalize(vec3f(-1.5,-1.3,2.1)-v.p); let h = normalize(sun+view);
    let caustic = 1.0+.42*(wave.x+wave.y);
    var c = s.a*light*caustic*.95;
    // Under the surface the water shines, above it the wet paper does.
    c += SAFE*scene.room.y*mix(pow(max(0.0,dot(n,h)),160.0)*.5,pow(max(0.0,dot(normalize(vec3f(wave*.55,1)),h)),420.0)*1.3,under);
    c += SAFE*scene.room.y*(.012+.09*exp(-pow(select(p.z,-1.0,close)/.0035,2.0)));
    return vec4f(c,1);
  }
  // Finished print: colour-exact under white light. Alpha marks it, so the
  // display transform leaves it alone.
  let s = magnified(textureSampleGrad(print,fine,uv,dx,dy).rgb,uv,spot.place,foot*250000.0);
  let w = scene.room.z;
  let shown = finish(s,-ray,spot.slope,spot.place,spot.at*250.0,foot*250.0,-scene.forward.z,vec2f(cos(f.pose.z),sin(f.pose.z)));
  return vec4f(mix(s*light,shown*w,smoothstep(.0,.6,w)),1.0-w);
}`

// Tools are traced as solids extruded from the outline the exposure uses.
const toolCode = common + /* wgsl */`
struct V { @builtin(position) at: vec4f, @location(0) @interpolate(flat) id: u32, @location(1) p: vec3f }
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) id: u32) -> V {
  let tool = scene.frame.tools[id]; let kind = i32(tool.b.w);
  let k = i/6u; let q = array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1))[i%6u];
  var c = vec3f(q,1); if (k%2u == 1u) { c = vec3f(q.x,-q.y,-1.0); }
  if (k/2u == 1u) { c = c.zxy; } else if (k/2u == 2u) { c = c.yzx; }
  let negative = tool.f.x > .5; let b = frameOf(kind);
  let box = select(boundsOf(kind),vec4f(b.xy-b.zw,b.xy+b.zw)+vec4f(-1,-1,1,1)*.05/tool.a.w,negative && kind != 2 && kind != 8); let q2 = (mix(box.xy,box.zw,c.xy*.5+.5))*extent(kind,tool.a.w)+c.xy*.008; let thick = thickOf(tool);
  let p = tool.a.xyz+vec3f(tool.b.x*q2.x-tool.b.y*q2.y,tool.b.y*q2.x+tool.b.x*q2.y,thick*.5+c.z*(thick*.5+.006));
  return V(clip(p),id,p);
}
fn thickOf(tool: Tool) -> f32 {
  if (i32(tool.b.w) < ${firstKind}) { return tool.b.z; }
  return select(tool.b.z*max(1.0,tool.a.w),.0088,tool.f.x > .5);
}
fn solid(p: vec3f, tool: Tool, thin: f32) -> f32 {
  let kind = i32(tool.b.w); let q = p-tool.a.xyz;
  let own = vec2f(tool.b.x*q.x+tool.b.y*q.y,tool.b.x*q.y-tool.b.y*q.x); let local = own/tool.a.w;
  let negative = tool.f.x > .5; let th = thickOf(tool)*.5; let z = abs(q.z-th);
  if (kind == 7) {
    let d = handOutline(local)*tool.a.w; let r = th*.98;
    let e = vec2f(max(d+r,0.0),z*.92);
    return max(length(e)-r,d);
  }
  let r = min(.0015,th*.6);
  let e = vec2f(faceOf(kind,own,tool.a.w,negative)+r,z-th+r);
  var d = min(max(e.x,e.y),0.0)+length(max(e,vec2f(0)))-r;
  if (!negative && (kind == 3 || kind == 4)) { d = min(d,length(vec2f(max(0.0,(wire(kind,local)+.0018)*tool.a.w),z))-max(.0018*tool.a.w,thin)); }
  return d;
}
struct Out { @location(0) colour: vec4f, @builtin(frag_depth) depth: f32 }
// A plant is three thin layers, met one after the other by the line of sight.
fn plant(id: u32, tool: Tool, ray: vec3f) -> Out {
  var f = scene.frame.pose; let kind = i32(tool.b.w); let up = plantLayers(kind); let eye = scene.eye.xyz;
  var colour = vec3f(0); var cover = 0.0; var far = -1.0; let chosen = i32(id) == i32(scene.extra.w);
  let raised = smoothstep(.008,.07,tool.a.z); let s = vec3f(-1.5,-1.3,2.1); let scale = tool.a.w;
  for (var i=0; i<3; i++) {
    let layer = select(i,2-i,ray.z < 0.0);
    let t = (tool.a.z+up[layer]*scale+.0008-eye.z)/ray.z; if (t < .02 || abs(ray.z) < .01) { continue; }
    let p = eye+ray*t; let q = p.xy-tool.a.xy; let local = vec2f(tool.b.x*q.x+tool.b.y*q.y,tool.b.x*q.y-tool.b.y*q.x)/scale;
    if (any(abs(local) > vec2f(.44))) { continue; }
    let here = plantAt(kind,local); let d = here[layer]*scale; let pixel = t*scene.eye.w/max(.2,abs(ray.z));
    let alpha = 1.0-smoothstep(-pixel*.6,pixel*.6,d); if (alpha < .01) { continue; }
    // The edges curl down a little, so the blades catch the light unevenly.
    let e = .0012; let g = vec2f(plantAt(kind,local+vec2f(e,0))[layer]-plantAt(kind,local-vec2f(e,0))[layer],plantAt(kind,local+vec2f(0,e))[layer]-plantAt(kind,local-vec2f(0,e))[layer])/(2.0*e);
    let bent = g*exp(d/(.007*scale))*.75+(here.w-.5)*.12; let n = normalize(vec3f(tool.b.x*bent.x-tool.b.y*bent.y,tool.b.y*bent.x+tool.b.x*bent.y,1));
    let albedo = mix(vec3f(.05,.06,.045),vec3f(.17,.20,.12),here.w);
    var c = albedo*(ambient(p,n,&f,i32(id))*1.25+projected(p,n,&f,i32(id),12)*2.2);
    let gloss = pow(saturate(dot(n,normalize(normalize(s-p)-ray))),24.0); c += SAFE*scene.room.y*gloss*.10+vec3f(scene.room.z*gloss*.08);
    let rim = 1.0-smoothstep(0.0,max(.0016*scale,pixel*1.6),-d);
    c += vec3f(select(.03,.10,chosen))*rim*(raised+f32(chosen)*.4)*(1.0-scene.room.z*.6);
    let a = alpha*mix(1.0,mix(.30,.72,rim),raised);
    colour += c*a*(1.0-cover); cover += a*(1.0-cover); if (far < 0.0) { far = t; }
  }
  if (cover < .02) { discard; }
  let at = clip(eye+ray*far); return Out(vec4f(colour,cover),at.z/at.w);
}
@fragment fn fs(v: V, @builtin(front_facing) front: bool) -> Out {
  var f = scene.frame.pose; let tool = scene.frame.tools[v.id];
  if (i32(tool.b.w) >= ${firstKind} && tool.f.x <= .5) { return plant(v.id,tool,normalize(v.p-scene.eye.xyz)); }
  let ray = normalize(v.p-scene.eye.xyz); let start = distance(v.p,scene.eye.xyz);
  let pixel = scene.eye.w; let kind0 = i32(tool.b.w);
  var t = start; var best = 1e3; var at = t;
  for (var i=0; i<72; i++) {
    let d = solid(scene.eye.xyz+ray*t,tool,t*pixel*.55);
    if (d/t < best) { best = d/t; at = t; }
    if (d < t*pixel*.15 || t > start+2.6*max(1.0,extent(kind0,tool.a.w))) { break; }
    t += max(d*.9,t*pixel*.2);
  }
  let alpha = 1.0-smoothstep(.0,pixel*1.1,best-pixel*.1);
  if (alpha < .02) { discard; }
  let p = scene.eye.xyz+ray*at;
  let e = max(.0006,at*pixel*.6);
  let n = normalize(vec3f(solid(p+vec3f(e,0,0),tool,0.0)-solid(p-vec3f(e,0,0),tool,0.0),
    solid(p+vec3f(0,e,0),tool,0.0)-solid(p-vec3f(0,e,0),tool,0.0),solid(p+vec3f(0,0,e),tool,0.0)-solid(p-vec3f(0,0,e),tool,0.0))+vec3f(0,0,1e-5));
  let kind = i32(tool.b.w);
  var albedo = vec3f(.085,.085,.088)*(.93+.14*soft(p.xy*300.0));
  if (kind == 6) { albedo = vec3f(.30,.30,.31); }
  if (kind == 7) { albedo = vec3f(.33,.235,.19); }
  let light = ambient(p,n,&f,i32(v.id));
  var colour = albedo*(light*1.25+projected(p,n,&f,i32(v.id),12)*2.2);
  let s = normalize(vec3f(-1.5,-1.3,2.1)-p);
  let gloss = pow(saturate(dot(n,normalize(s-ray))),select(38.0,14.0,kind == 7));
  colour += SAFE*scene.room.y*gloss*select(.12,.05,kind == 7)+vec3f(scene.room.z*gloss*.08);
  colour += light*.30*pow(saturate(1.0-max(0.0,dot(n,-ray))),4.0);
  if (i32(v.id) == i32(scene.extra.w)) {
    // Cut edge glows softly on the tool in hand.
    colour += (vec3f(.10)+SAFE*.05)*pow(saturate(1.0-abs(n.z)),1.5)*(1.0-scene.room.z*.6);
  }
  // Raised tools are drawn like clear film, so that the picture and the shadow
  // under them stay in sight. In the light they block everything as before.
  let q = p.xy-tool.a.xy;
  let flat = vec2f(tool.b.x*q.x+tool.b.y*q.y,tool.b.x*q.y-tool.b.y*q.x);
  let inside = -faceOf(kind,flat,tool.a.w,tool.f.x > .5);
  let raised = smoothstep(.008,.07,tool.a.z);
  let rim = 1.0-smoothstep(0.0,max(.0035,at*pixel*2.2),inside);
  let chosen = i32(v.id) == i32(scene.extra.w);
  colour += vec3f(select(.05,.13,chosen))*rim*raised*(1.0-scene.room.z*.6);
  var cover = alpha*mix(1.0,mix(select(.2,.3,kind == 7),.8,rim),raised);
  if (kind == 8) {
    // The gradient is a sheet of film, dark at one end.
    let dark = mix(gradient(flat.y,tool.a.w,.0004,0.0),gradient(-flat.y,tool.a.w,.0004,0.0),tool.f.x);
    cover = alpha*mix(mix(.12+.86*dark,.05+.40*dark,raised),.8,rim*.8); colour += vec3f(.02)*(1.0-dark);
  }
  // A soft edge thins out toward its rim.
  if (tool.f.z > 0.0) { let thin = mix(.25,1.0,smoothstep(0.0,tool.f.z*1.6,inside)); colour *= mix(thin,1.0,rim); cover *= mix(thin,1.0,rim); }
  let c = clip(p);
  return Out(vec4f(colour*cover,cover),c.z/c.w);
}`

// Filters and the cel are thin sheets you look through: first their colour, laid
// over what is behind them, then the light they give back themselves.
const panes = 56
const sheetCode = common + /* wgsl */`
struct V { @builtin(position) at: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) n: vec3f, @location(3) @interpolate(flat) id: u32 }
fn faceAt(uv: vec2f, t: Tool) -> vec3f {
  var q: vec3f;
  if (i32(t.b.w) == ${gelKind}) { q = vec3f((uv-.5)*vec2f(.26,.2)*t.a.w,0); }
  else { let c = scene.frame.cels[i32(t.e.w)]; q = celFace(uv,c.shape.x,c.corners,c.edges,c.sides.zw,c.sides.x)*c.shape.y*t.a.w; }
  return t.a.xyz+vec3f(t.b.x*q.x-t.b.y*q.y,t.b.y*q.x+t.b.x*q.y,q.z);
}
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) id: u32) -> V {
  let corner = array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(0,1),vec2f(0,1),vec2f(1,0),vec2f(1,1))[i%6u];
  let cell = i/6u; let uv = (vec2f(f32(cell%${panes}u),f32(cell/${panes}u))+corner)/${panes}.0; let t = scene.frame.tools[id];
  let p = faceAt(uv,t); let e = .002; let n = cross(faceAt(uv+vec2f(e,0),t)-faceAt(uv-vec2f(e,0),t),faceAt(uv+vec2f(0,e),t)-faceAt(uv-vec2f(0,e),t));
  // Sheets at one height lie on each other in the order of their numbers.
  return V(clip(p+vec3f(0,0,.0006+.00015*f32(id))),uv,p,normalize(n*sign(n.z+1e-12)),id);
}
fn painted(v: V, dx: vec2f, dy: vec2f) -> vec4f {
  if (i32(scene.frame.tools[v.id].b.w) == ${gelKind}) { let w = gelBands(i32(scene.frame.tools[v.id].e.z)); return vec4f(saturate(TO_SEEN*w),1); }
  let id = i32(scene.frame.tools[v.id].e.w); return celFine(id,fine,v.uv,dx,dy,scene.frame.cels[id].shape.w);
}
@fragment fn through(v: V) -> @location(0) vec4f {
  let s = painted(v,dpdx(v.uv),dpdy(v.uv)); let ray = normalize(v.p-scene.eye.xyz); let steep = abs(dot(normalize(v.n),ray));
  // Raised, it is drawn thinner than it is, so that the picture under it stays
  // in sight. The light meets all of it.
  let raised = smoothstep(.008,.07,scene.frame.tools[v.id].a.z);
  return vec4f(mix(max(s.rgb+1.0-s.a,vec3f(.004)),vec3f(1),.4*raised)*clearFilm(steep),1);
}
// Peg holes in the clear strip on top: a round one between two slots.
fn peg(v: vec2f, c: f32) -> f32 {
  // In lengths of the longer side of the cel.
  let q = vec2f((v.x-.5)*min(1.0,c),v.y*min(1.0,1.0/c)-.043);
  return min(length(q)-.0115,length(vec2f(max(0.0,abs(abs(q.x)-.19)-.017),q.y))-.0085);
}
@fragment fn shine(v: V) -> @location(0) vec4f {
  let dx = dpdx(v.uv); let dy = dpdy(v.uv); let s = painted(v,dx,dy); var f = scene.frame.pose; let t = scene.frame.tools[v.id]; let id = i32(v.id); let gel = i32(t.b.w) == ${gelKind}; let one = i32(t.e.w); let shape = scene.frame.cels[one].shape;
  let ray = normalize(v.p-scene.eye.xyz); var n = normalize(v.n); let flip = select(1.0,-1.0,dot(n,ray) > 0.0); n *= flip;
  let pixel = distance(v.p,scene.eye.xyz)*scene.eye.w; let up = n*sign(n.z+1e-6);
  let wide = vec2f(1.0,1.0/shape.x)*shape.y; let size = select(wide,vec2f(.26,.2),gel)*t.a.w;
  // Film is never quite flat, so what it mirrors sways a little.
  let q = v.uv*size; let e = .004; let wave = vec2f(soft(q*14.0+vec2f(e,0)*14.0)-soft(q*14.0-vec2f(e,0)*14.0),soft(q*14.0+vec2f(0,e)*14.0)-soft(q*14.0-vec2f(0,e)*14.0))/(2.0*e)*.0035;
  var bump = vec2f(0); var body = s.rgb*.05+.004;
  if (!gel) {
    // Opaque paint on the film: flat and even, thicker where a colour ends, so
    // its edges stand up and catch the lamp.
    let step = max(vec2f(.0011)/wide,(abs(dx)+abs(dy))); let g = vec3f(.45,.45,.45);
    let l = celFine(one,fine,v.uv-vec2f(step.x,0),dx,dy,0.0); let r = celFine(one,fine,v.uv+vec2f(step.x,0),dx,dy,0.0);
    let o = celFine(one,fine,v.uv-vec2f(0,step.y),dx,dy,0.0); let u = celFine(one,fine,v.uv+vec2f(0,step.y),dx,dy,0.0);
    bump = vec2f(r.a-l.a+dot(r.rgb-l.rgb,g)*.5,u.a-o.a+dot(u.rgb-o.rgb,g)*.5)*.30*smoothstep(.006,.0012,pixel);
    let grain = .97+.06*soft(q*vec2f(700.0,520.0)); body = s.rgb*.34*grain+.018*s.a+.004;
  }
  let tilt = wave+bump; let m = normalize(n-vec3f(t.b.x*tilt.x-t.b.y*tilt.y,t.b.y*tilt.x+t.b.x*tilt.y,0.0)*flip);
  var c = body*(ambient(v.p,up,&f,id)*1.35+projected(v.p,up,&f,id,12)*select(.55,.7,gel));
  let lamp = normalize(vec3f(-1.5,-1.3,2.1)-v.p); let h = saturate(dot(m,normalize(lamp-ray)));
  let grazing = .0387+.9613*pow(1.0-saturate(-dot(m,ray)),5.0); let mirror = reflect(ray,m);
  // The lamp itself, its glow on the wall, and a dim room above.
  let room = smoothstep(.15,.95,mirror.z)*(.35+.65*smoothstep(-.35,.25,.8*mirror.x-.6*mirror.y+.18));
  c += SAFE*scene.room.y*(pow(h,420.0)*1.3+pow(h,34.0)*.10+grazing*.55*room)+vec3f(scene.room.z*pow(h,60.0)*.2);
  // The cut edge catches light, more so on the sheet in hand.
  let near = min(v.uv,1.0-v.uv)*size; let line = max(.0016,pixel*1.6); var rim = 1.0-smoothstep(0.0,line,min(near.x,near.y));
  if (!gel) { let d = abs(peg(v.uv,shape.x)*shape.y/min(1.0,shape.x)*t.a.w); rim = max(rim,.8*(1.0-smoothstep(0.0,max(.0011,pixel*1.4),d))); }
  c += (vec3f(select(.035,.13,id == i32(scene.extra.w)))+SAFE*.09*scene.room.y)*rim*(1.0-scene.room.z*.6);
  // Paint covers what is behind it a little more than its colour alone would.
  return vec4f(c,max(rim*.25,select(.22*s.a,0.0,gel)*(1.0-.6*smoothstep(.008,.07,t.a.z))));
}`

const headCode = common + /* wgsl */`
struct V { @builtin(position) at: vec4f, @location(0) ndc: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let q = vec2f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0); return V(vec4f(q,.5,1),q);
}
fn box3(p: vec3f, h: vec3f, r: f32) -> f32 { let q = abs(p)-h+r; return length(max(q,vec3f(0)))+min(0.0,max(q.x,max(q.y,q.z)))-r; }
fn tube(p: vec3f, r: f32, h: f32) -> f32 { let d = vec2f(length(p.xy)-r,abs(p.z)-h); return min(0.0,max(d.x,d.y))+length(max(d,vec2f(0))); }
fn machine(p: vec3f) -> vec2f {
  let l = scene.frame.pose.lens.x; let q = p-vec3f(0,0,l);
  var d = vec2f(box3(p-vec3f(0,-.98,1.9),vec3f(.055,.035,1.9),.012),1.0);
  d = min(d,vec2f(box3(p-vec3f(0,-.98,.03),vec3f(.17,.11,.03),.01),1.0));
  let arm = min(box3(q-vec3f(0,-.55,.36),vec3f(.07,.42,.045),.012),box3(q-vec3f(0,-.98,.36),vec3f(.11,.085,.13),.015));
  if (arm < d.x) { d = vec2f(arm,2.0); }
  let lens = min(tube(q-vec3f(0,0,.045),.075,.045),min(tube(q-vec3f(0,0,.10),.10,.012),tube(q-vec3f(0,0,.03),.083,.012)));
  if (lens < d.x) { d = vec2f(lens,3.0); }
  let h = clamp((q.z-.11)/.22,0.0,1.0); let fold = .009*abs(fract(q.z*34.0)-.5);
  let bellows = max(box3(q-vec3f(0,0,.22),vec3f(vec2f(mix(.095,.17,h))+fold,.11),.02),0.0)*.7;
  if (bellows < d.x) { d = vec2f(bellows,4.0); }
  let carrier = box3(q-vec3f(0,0,.36),vec3f(.25,.21,.022),.008);
  if (carrier < d.x) { d = vec2f(carrier,2.0); }
  let house = min(box3(q-vec3f(0,0,.62),vec3f(.215,.19,.225),.05),box3(q-vec3f(0,0,.90),vec3f(.15,.13,.06),.03));
  if (house < d.x) { d = vec2f(house,5.0); }
  return d;
}
struct Out { @location(0) colour: vec4f, @builtin(frag_depth) depth: f32 }
@fragment fn fs(v: V) -> Out {
  let ray = viewRay(v.ndc); var t = .1; var best = 1e3; var at = t; var id = 0.0;
  let pixel = scene.eye.w;
  for (var i=0; i<90; i++) {
    let d = machine(scene.eye.xyz+ray*t);
    if (d.x/t < best) { best = d.x/t; at = t; id = d.y; }
    if (d.x < t*pixel*.3 || t > 14.0) { break; }
    t += d.x*.92;
  }
  let alpha = (1.0-smoothstep(0.0,pixel*1.1,best-pixel*.25))*scene.extra.z;
  if (alpha < .01) { discard; }
  var f = scene.frame.pose;
  let p = scene.eye.xyz+ray*at; let e = .0012;
  let n = normalize(vec3f(machine(p+vec3f(e,0,0)).x-machine(p-vec3f(e,0,0)).x,machine(p+vec3f(0,e,0)).x-machine(p-vec3f(0,e,0)).x,machine(p+vec3f(0,0,e)).x-machine(p-vec3f(0,0,e)).x)+vec3f(0,0,1e-6));
  var albedo = vec3f(.10); if (id == 1.0) { albedo = vec3f(.24); } if (id == 4.0) { albedo = vec3f(.035); } if (id == 5.0) { albedo = vec3f(.13); } if (id == 3.0) { albedo = vec3f(.05); }
  let s = normalize(vec3f(-1.5,-1.3,2.1)-p); let eye = normalize(vec3f(-1.4,2.0,1.2)-p*.4);
  var c = albedo*(SAFE*scene.room.y*(max(0.0,dot(n,s))*1.0+max(0.0,dot(n,eye))*.5+.12)+vec3f(scene.room.z)*(.35+.5*max(0.0,n.z)));
  // Light returned by the paper picks out the underside of the head.
  let bounce = textureSampleLevel(glow,smp,vec2f(.5),20.0);
  c += (albedo+.02)*seen(bounce)*scene.room.x*scene.look.z*f.light.x*max(0.0,-n.z*.7+.3)*.5/(1.0+max(0.0,p.z-.3)*1.2);
  c += SAFE*scene.room.y*.10*pow(max(0.0,dot(n,normalize(s-ray))),30.0);
  let q = p-vec3f(0,0,f.lens.x);
  if (id == 3.0 && n.z < -.5 && length(q.xy) < .056) { c = mix(c,TUNGSTEN*1.6*scene.room.x+vec3f(.004),smoothstep(f.lens.w+.012,f.lens.w,length(q.xy))); }
  let k = clip(p);
  return Out(vec4f(c*alpha,alpha),k.z/k.w);
}`

// Dust in the beam: enough to read the cone and the height of what is in it.
const beamCode = common + /* wgsl */`
struct V { @builtin(position) at: vec4f, @location(0) ndc: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let q = vec2f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0); return V(vec4f(q,0,1),q);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  var f = scene.frame.pose; let ray = viewRay(v.ndc); let eye = scene.eye.xyz;
  // Enter and leave the pyramid of light exactly, so few smooth steps suffice.
  var a = 0.0; var b = 12.0; let h = f.lens.x;
  let half = .5*f.lens.y*vec2f(1.0,1.0/f.film.x);
  for (var i=0; i<6; i++) {
    var n = vec3f(0); var d = 0.0;
    if (i < 4) {
      let s = select(-1.0,1.0,(i&1) == 1); let axis = i/2;
      n = vec3f(select(0.0,s,axis == 0),select(0.0,s,axis == 1),half[axis]/h); d = half[axis];
    } else { n = vec3f(0,0,select(-1.0,1.0,i == 5)); d = select(0.0,h-.02,i == 5); }
    let slope = dot(n,ray); let gap = d-dot(n,eye);
    if (abs(slope) < 1e-6) { if (gap < 0.0) { discard; } continue; }
    if (slope > 0.0) { b = min(b,gap/slope); } else { a = max(a,gap/slope); }
  }
  if (b <= a) { discard; }
  let eye2 = eyes(); let steps = 16; var total = vec3f(0);
  let j = .5+.35*(dither(v.at.xy)-.5);
  for (var i=0; i<steps; i++) {
    let p = eye+ray*mix(a,b,(f32(i)+j)/f32(steps));
    let r = image(p,vec3f(0,0,1),&f);
    let q = abs(r.uv-.5)-.5;
    let g = textureSampleLevel(glow,smp,r.uv,6.5);
    total += stained(max(g.rgb,vec3f(0))*eye2.rgb+g.a*TUNGSTEN*eye2.a,colourBetween(p,p,vec3f(0,0,h),f.lens.w,vec3f(0,0,h),f.lens.w,.006,-1,true))*min(r.gain,f.light.x*30.0)*smoothstep(0.0,-.05,max(q.x,q.y))*visibleAlong(p,p,vec3f(0,0,h),f.lens.w,.006,&f,-1,true);
  }
  return vec4f(total*(b-a)/f32(steps)*scene.room.x*scene.look.z*f.light.z*.10*(1.0-smoothstep(.93,1.0,-ray.z)*.75),0);
}`

const postCode = /* wgsl */`
struct V { @builtin(position) at: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let q = vec2f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0); return V(vec4f(q,0,1),q*vec2f(.5,-.5)+.5);
}
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var beam: texture_2d<f32>;
fn dither(p: vec2f) -> f32 { return fract(52.9829189*fract(dot(p,vec2f(.06711056,.00583715)))); }
@fragment fn fs(v: V) -> @location(0) vec4f {
  let s = textureLoad(image,vec2i(v.at.xy),0);
  var halo = vec3f(0);
  for (var i=1.0; i<6.0; i+=1.0) { halo += textureSampleLevel(bloom,smp,v.uv,i).rgb*exp2(-i*.35); }
  let dim = saturate(s.a);
  var c = s.rgb+textureSampleLevel(beam,smp,v.uv,0).rgb+halo*.045*dim;
  let q = v.uv-.5; c *= 1.0-dot(q,q)*.45*dim;
  // Eyes in the dark: gentle shoulder, colours thin out toward black.
  let y = dot(c,vec3f(.35,.5,.15));
  let eye = 1.0-exp(-c*1.35);
  c = mix(clamp(c,vec3f(0),vec3f(1)),eye,dim);
  let e = select(12.92*c,1.055*pow(c,vec3f(1.0/2.4))-.055,c > vec3f(.0031308));
  return vec4f(e+(dither(v.at.xy)-.5)/255.0,1);
}`

export function createScene(engine, canvas) {
  const { device, kit } = engine
  const context = canvas.getContext('webgpu')
  const format = navigator.gpu.getPreferredCanvasFormat()
  context.configure({ device, format, alphaMode: 'opaque' })
  const hdr = 'rgba16float', samples = 4
  const dye = { color: { srcFactor: 'zero', dstFactor: 'src' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } }
  const over = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } }
  const bindLayout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: 3, buffer: { type: 'read-only-storage' } },
    { binding: 1, visibility: 3, sampler: {} },
    ...[2, 3, 4].map(binding => ({ binding, visibility: 2, texture: {} })),
    { binding: 5, visibility: 2, sampler: {} }, ...Array.from({ length: celMany }, (_, i) => 10 + i).map(binding => ({ binding, visibility: 2, texture: { viewDimension: '2d-array' } })),
    { binding: 6, visibility: 2, buffer: { type: 'read-only-storage' } },
    ...[7, 8].map(binding => ({ binding, visibility: 2, texture: { viewDimension: '2d-array' } })), { binding: 9, visibility: 2, sampler: {} },
  ] })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindLayout] })
  const make = (code, label, { blend, cull = 'none', flat = false, entryPoint = 'fs' } = {}) => {
    const module = device.createShaderModule({ label, code })
    return device.createRenderPipelineAsync({ label, layout, vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint, targets: [{ format: hdr, blend }] },
      primitive: { cullMode: cull }, ...!flat && { multisample: { count: samples },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less-equal' } } })
  }
  // The whole of it takes long to compile the first time. At first no tool is
  // out and no print is made, so begin without the parts which draw those.
  const bare = code => code.replace('  var light = 1.0;\n  for (var i=0; i<toolCount(); i++) {', m => '  return 1.0;\n' + m)
    .replace('  var left = vec3f(1);', m => '  return vec3f(1);\n' + m)
    .replace('  if (mode < 1.5) {\n    var wave', m => '  return vec4f(0);\n' + m)
  const enlarger = make(headCode, 'Enlarger', { blend: over }), beam = make(beamCode, 'Beam', { flat: true })
  const ready = Promise.all([make(bare(roomCode), 'Room at first'), make(bare(paperCode), 'Paper at first'), null, enlarger, beam])
  const whole = ready.then(() => Promise.all([make(roomCode, 'Room'), make(paperCode, 'Paper'), make(toolCode, 'Tools', { blend: over, cull: 'front' }), enlarger, beam,
    make(sheetCode, 'Color of the sheets', { blend: dye, entryPoint: 'through' }), make(sheetCode, 'Shine of the sheets', { blend: over, entryPoint: 'shine' })]))
  const postModule = device.createShaderModule({ code: postCode })
  const post = device.createRenderPipeline({ layout: 'auto', vertex: { module: postModule, entryPoint: 'vs' }, fragment: { module: postModule, entryPoint: 'fs', targets: [{ format }] } })
  const fine = device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 8 })
  const uniforms = device.createBuffer({ size: (head + frameFloats) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  const magnify = device.createBuffer({ size: grainFloats * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  let magnified = null
  let pipelines, targets = {}, bloom, sized = ''
  ready.then(p => pipelines = p)
  whole.then(p => pipelines = p)
  function resize(w, h) {
    if (sized === w + '/' + h) return
    sized = w + '/' + h
    Object.values(targets).forEach(t => t.destroy()); bloom?.destroy()
    canvas.width = w; canvas.height = h
    const attach = GPUTextureUsage.RENDER_ATTACHMENT
    targets = {
      colour: device.createTexture({ size: [w, h], format: hdr, sampleCount: samples, usage: attach }),
      depth: device.createTexture({ size: [w, h], format: 'depth32float', sampleCount: samples, usage: attach }),
      flat: device.createTexture({ size: [w, h], format: hdr, usage: attach | GPUTextureUsage.TEXTURE_BINDING }),
    }
    // Lit air has no fine detail. Half the resolution is plenty.
    targets.beam = device.createTexture({ size: [Math.ceil(w / 2), Math.ceil(h / 2)], format: hdr, usage: attach | GPUTextureUsage.TEXTURE_BINDING })
    bloom = kit.texture(Math.max(1, w >> 1), Math.max(1, h >> 1), { mips: 7 })
  }

  // view: { x, y, yaw, pitch, distance } plus viewport width, height, inset.
  const lensOf = (view, size) => {
    const fy = 1 / Math.tan(.29), fx = fy * size.height / size.width
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch)
    const back = [sy * cp, cy * cp, sp]
    return { fx, fy, shift: size.shift ?? 0, eye: [view.x + back[0] * view.distance, view.y + back[1] * view.distance, (view.z ?? 0) + back[2] * view.distance],
      right: [cy, -sy, 0], up: [-sy * sp, -cy * sp, cp], forward: back.map(v => -v), pixel: 2 * Math.tan(.29) / size.height }
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  function toScreen(view, size, p) {
    const l = lensOf(view, size), q = p.map((v, i) => v - l.eye[i]), z = dot(q, l.forward)
    return { x: (dot(q, l.right) * l.fx / z + l.shift + 1) * size.width / 2, y: (1 - dot(q, l.up) * l.fy / z) * size.height / 2, z }
  }
  function rayAt(view, size, x, y) {
    const l = lensOf(view, size), u = (x / size.width * 2 - 1 - l.shift) / l.fx, v = (1 - y / size.height * 2) / l.fy
    const d = l.forward.map((f, i) => f + l.right[i] * u + l.up[i] * v), k = 1 / Math.hypot(...d)
    return { o: l.eye, d: d.map(v => v * k) }
  }

  // The spot of the sheet in the middle of the view, for the magnifier.
  function closeLook(view, l, room, curl, angle) {
    const { x, y, distance } = view, aspect = engine.aspect, at = { x: 0, y: 0, eye: [0, 0, 1], distance: Math.max(distance, 1), aspect, ...axes(room.paper === 'print' ? angle : 0) }
    if (distance >= closeUp || room.paper === 'project') return lookAt({ ...at, distance: Math.max(distance, closeUp) })
    if (room.paper === 'print') {
      const [u, v] = onto(x, y, angle)
      return lookAt({ x: u, y: v, eye: [l.eye[0] - x, l.eye[1] - y, l.eye[2] - curl], distance, aspect, slope: warpSlope(u, v), ...axes(angle) })
    }
    // Water makes the sheet in a tray look as if it lay just below the surface.
    const spot = room.sheet?.find(() => [x, y]), [px, py, pz] = spot ? room.sheet.point(...spot) : []
    if (!spot || pz > -.01) return lookAt({ ...at, distance: closeUp })
    const [u, v] = room.sheet.own(...spot)
    return lookAt({ x: u, y: v, eye: [l.eye[0] - px, l.eye[1] - py, l.eye[2]], distance, aspect, ...axes(room.sheet.angle + room.sheet.quarter * Math.PI / 2) })
  }
  function draw(view, size, state, room) {
    if (!pipelines || !engine.negative.glow || !engine.print) return false
    resize(Math.round(size.width * size.ratio), Math.round(size.height * size.ratio))
    // Distances count from the surface of the sheet, however it curls.
    const curl = room.paper === 'print' ? warpHeight(...onto(view.x, view.y, state.angle)) : 0
    if (curl) view = { ...view, z: view.z + curl }
    const l = lensOf(view, size)
    const data = new Float32Array(head + frameFloats), film = engine.negative.look()
    const mode = { project: 0, wet: 1, sharp: 1.15, fixed: 1.25, print: 2 }[room.paper], close = closeLook(view, l, room, curl, state.angle)
    if (magnified !== room.grain) { magnified = room.grain; device.queue.writeBuffer(magnify, 0, packGrain(magnified ?? usualGrain())) }
    data.set([...l.eye, l.pixel / size.ratio, ...l.right, l.fx, ...l.up, l.fy, ...l.forward, l.shift,
      room.lamp, room.safe, room.white, room.time, mode, room.tray, room.exposure, engine.aspect,
      room.ripple, Number(!!state.color), room.head, room.selected ?? -1,
      ...room.carry ?? new Sheet(engine.aspect).shape(), Math.min(.01, view.distance * .2), canvas.width, canvas.height, film.seed,
      ...close, film.width, film.height, film.micron, (state.color ? cloudSigma : silverSigma) * film.grain.size, ...film.noise])
    data.set(packFrame(room.tools ? state : { ...state, tools: [] }), head)
    // Close to the paper there is hardly any lit air left to look through.
    // Seen from overhead the cone would only veil the picture on the paper.
    const haze = room.beam ? Math.max(0, Math.min(1, view.distance - .8)) * Math.max(0, Math.min(1, (1.4 - view.pitch) / .5)) : 0
    data[head + 14] = haze
    device.queue.writeBuffer(uniforms, 0, data)
    const group = device.createBindGroup({ layout: bindLayout, entries: [{ buffer: uniforms }, kit.linear, engine.negative.glow.createView(), engine.proof.createView(), engine.print.createView(), fine, { buffer: magnify }, engine.plants.edge.createView(), engine.plants.soft.createView(), kit.linear, ...engine.cels]
      .map((resource, binding) => ({ binding, resource })) })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: targets.colour.createView(), resolveTarget: targets.flat.createView(), loadOp: 'clear', storeOp: 'discard' }],
      depthStencilAttachment: { view: targets.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    })
    pass.setBindGroup(0, group)
    const [roomP, paperP, toolP, headP, beamP, dyeP, shineP] = pipelines
    pass.setPipeline(roomP); pass.draw(3)
    pass.setPipeline(paperP); pass.draw(grid * grid * 6)
    if (room.head > .01) {
      // Trace the machine only inside its outline on screen.
      const h = data[head + 8], w = canvas.width, tall = canvas.height
      const boxes = [[-.27, -1.1, 0, .27, -.86, 3.85], [-.27, -1.1, h - .01, .27, .22, h + .98]]
      pass.setPipeline(headP)
      let x0 = w, y0 = tall, x1 = 0, y1 = 0
      for (const b of boxes) for (let i = 0; i < 8; i++) {
        const q = toScreen(view, size, [b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]])
        if (q.z < .05) { x0 = y0 = 0; x1 = w; y1 = tall; continue }
        x0 = Math.min(x0, q.x * size.ratio - 2); x1 = Math.max(x1, q.x * size.ratio + 2)
        y0 = Math.min(y0, q.y * size.ratio - 2); y1 = Math.max(y1, q.y * size.ratio + 2)
      }
      x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(w, Math.ceil(x1)); y1 = Math.min(tall, Math.ceil(y1))
      if (x1 > x0 && y1 > y0) { pass.setScissorRect(x0, y0, x1 - x0, y1 - y0); pass.draw(3); pass.setScissorRect(0, 0, w, tall) }
    }
    if (room.tools && toolP) {
      const order = state.tools.map((t, i) => ({ t, i })).filter(({ t }) => t)
        .map(({ t, i }) => ({ i, d: Math.hypot(t.x - l.eye[0], t.y - l.eye[1], t.z - l.eye[2]) })).sort((a, b) => b.d - a.d)
      for (const { i } of order) {
        if (!shapes[i].film) { pass.setPipeline(toolP); pass.draw(36, 1, 0, i); continue }
        for (const p of [dyeP, shineP]) { pass.setPipeline(p); pass.draw(panes * panes * 6, 1, 0, i) }
      }
    }
    pass.end()
    const air = encoder.beginRenderPass({ colorAttachments: [{ view: targets.beam.createView(), loadOp: 'clear', storeOp: 'store' }] })
    if (room.lamp > .01 && haze > 0) { air.setBindGroup(0, group); air.setPipeline(beamP); air.draw(3) }
    air.end()
    kit.compute(encoder, 'Reduce', kit.reduceCode, [targets.flat, kit.level(bloom, 0), kit.linear], bloom.width, bloom.height)
    kit.buildMips(encoder, bloom)
    const last = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] })
    last.setPipeline(post)
    last.setBindGroup(0, device.createBindGroup({ layout: post.getBindGroupLayout(0), entries: [targets.flat.createView(), kit.linear, bloom.createView(), targets.beam.createView()].map((resource, binding) => ({ binding, resource })) }))
    last.draw(3); last.end()
    device.queue.submit([encoder.finish()])
    return true
  }
  return { draw, toScreen, rayAt, ready, whole }
}
