// Finished prints in the hand: a slightly curled sheet to tilt in the light
// and to put under the magnifier. All panes share one point of view.
import { axes, lookAt, lookFloats, onto, surfaceWGSL, warpHeight, warpSlope } from './surface.js'
import { grainFloats, packGrain, usualGrain } from './grain.js'
import { mipCount } from './gpu.js'

const code = surfaceWGSL + /* wgsl */`
struct K { eye: vec4f, right: vec4f, up: vec4f, forward: vec4f, sheet: vec4f, way: vec4f, look: Look } // w: pixel angle, tan x, tan y, facing | aspect, width, height | cosine and sine of its turn
@group(0) @binding(0) var<uniform> k: K;
@group(0) @binding(1) var print: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var<storage,read> magnify: array<vec4f>;
fn grainAt(i: u32) -> vec4f { return magnify[i]; }
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0,0,1); }
fn box(p: vec2f, h: vec2f, r: f32) -> f32 { let q = abs(p)-h+r; return length(max(q,vec2f(0)))+min(0.0,max(q.x,q.y))-r; }
fn shade(at: vec2f) -> vec3f {
  let ndc = vec2f(at.x/k.sheet.y*2.0-1.0,1.0-at.y/k.sheet.z*2.0);
  let ray = normalize(k.forward.xyz+k.right.xyz*ndc.x*k.right.w+k.up.xyz*ndc.y*k.up.w);
  // A dark table which fades into a dark room.
  let dim = vec3f(.0042); if (ray.z > -.002) { return dim; }
  let half = vec2f(.5,.5/k.sheet.x);
  // The table, with the shadow of the lifted sheet.
  let t = (k.eye.z+.012)/-ray.z; let floor = k.eye.xyz+ray*t; let lifted = max(0.0,warp(clamp(unturned(floor.xy,k.way.xy),-half,half)).x);
  let s = box(unturned(floor.xy-vec2f(.10,.16)*(lifted+.012),k.way.xy),half,.01); let blur = .010+lifted*.9;
  var c = dim+vec3f(.0088)*exp(-dot(floor.xy,floor.xy)*.22); c *= 1.0-.8*smoothstep(blur,-blur,s);
  let hit = resting(k.eye.xyz,ray,k.look,k.sheet.x); let foot = hit.away*k.eye.w;
  let tilt = max(.08,-ray.z); let d = box(hit.at,half,.0012);
  let cover = smoothstep(.6,-.6,d/foot*mix(tilt,1.0,.5));
  if (cover > 0.0) {
    let uv = hit.at*vec2f(1.0,k.sheet.x)+.5;
    // Footprint of the pixel on the slanted sheet.
    let along = normalize(unturned(ray.xy,k.way.xy)+vec2f(1e-6,0)); let wide = vec2f(-along.y,along.x);
    var p = textureSampleGrad(print,smp,uv,along*foot/tilt*vec2f(1.0,k.sheet.x),wide*foot*vec2f(1.0,k.sheet.x)).rgb;
    p = magnified(p,uv,hit.place,foot*250000.0);
    p = finish(p,-ray,hit.slope,hit.place,hit.at*250.0,foot*250.0,k.forward.w,k.way.xy);
    // The cut edge of the paper catches a little light when seen aslant.
    p += vec3f(.05)*smoothstep(-.0022,-.0004,d)*(1.0-k.forward.w)*2.0;
    c = mix(c,p,cover);
  }
  return c;
}
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let c = clamp(shade(at.xy),vec3f(0),vec3f(1));
  let e = select(12.92*c,1.055*pow(c,vec3f(1.0/2.4))-.055,c > vec3f(.0031308));
  return vec4f(e+(fract(52.9829189*fract(dot(at.xy,vec2f(.06711056,.00583715))))-.5)/255.0,1);
}`
const shrink = /* wgsl */`
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct V { @builtin(position) at: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0); return V(vec4f(q,0,1),q*vec2f(.5,-.5)+.5); }
@fragment fn fs(v: V) -> @location(0) vec4f {
  let o = .75/vec2f(textureDimensions(image));
  return .25*(textureSample(image,smp,v.uv+o)+textureSample(image,smp,v.uv-o)+textureSample(image,smp,v.uv+vec2f(o.x,-o.y))+textureSample(image,smp,v.uv+vec2f(-o.x,o.y)));
}`
const lens = Math.tan(.27) // half the height of the view

export function createViewer(device) {
  const format = navigator.gpu.getPreferredCanvasFormat(), picture = 'rgba8unorm-srgb'
  const pipe = (source, target) => { const module = device.createShaderModule({ code: source }); return device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format: target }] } }) }
  const main = pipe(code, format), mips = pipe(shrink, picture)
  const linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 8 })
  const passes = (encoder, view, pipeline, group) => {
    const p = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] })
    p.setPipeline(pipeline); p.setBindGroup(0, group); p.draw(3); p.end()
  }
  async function upload(blob) {
    const image = await createImageBitmap(blob), { width, height } = image
    const texture = device.createTexture({ label: 'Print in the viewer', size: [width, height], format: picture, mipLevelCount: mipCount(width, height),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
    device.queue.copyExternalImageToTexture({ source: image }, { texture }, [width, height]); image.close()
    const encoder = device.createCommandEncoder(), view = i => texture.createView({ baseMipLevel: i, mipLevelCount: 1 })
    for (let i = 1; i < texture.mipLevelCount; i++) passes(encoder, view(i), mips,
      device.createBindGroup({ layout: mips.getBindGroupLayout(0), entries: [{ binding: 0, resource: view(i - 1) }, { binding: 1, resource: linear }] }))
    device.queue.submit([encoder.finish()])
    return texture
  }
  // The camera looks at the point (x, y) of the sheet. turn and lean are the
  // shortest rotation away from straight on, so the picture never rolls.
  function camera({ x, y, lean, turn, distance, angle: way }, width, height) {
    const lift = warpHeight(...onto(x, y, way))
    const angle = Math.hypot(turn, lean), k = angle ? Math.sin(angle) / angle : 1, c = Math.cos(angle)
    const a = turn * k, b = lean * k, q = 1 / (1 + c)
    const back = [a, b, c], right = [1 - a * a * q, -a * b * q, -a], up = [a * b * q, b * b * q - 1, b]
    return { back, right, up, height: lift, eye: back.map((v, i) => v * distance + [x, y, lift][i]), tx: lens * width / height, ty: lens }
  }
  // Where the line of sight through a point of the pane meets the sheet.
  function spot(view, width, height, px, py) {
    const c = camera(view, width, height), u = (px / width * 2 - 1) * c.tx, v = (1 - py / height * 2) * c.ty
    const d = c.back.map((b, i) => -b + c.right[i] * u + c.up[i] * v), t = (c.eye[2] - c.height) / Math.max(1e-3, -d[2])
    return [c.eye[0] + d[0] * t, c.eye[1] + d[1] * t]
  }
  // How far away a sheet of this width and height fills the pane.
  const fit = ([w, h], width, height) => Math.max(h, w * height / width) / .88 / 2 / lens
  function pane(canvas, meta) {
    const context = canvas.getContext('webgpu'), uniform = device.createBuffer({ size: 96 + lookFloats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    const magnify = device.createBuffer({ size: grainFloats * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
    device.queue.writeBuffer(magnify, 0, packGrain(meta.grain?.layers ? meta.grain : usualGrain(meta)))
    let texture = null, group = null, closed = false
    context.configure({ device, format, alphaMode: 'opaque' })
    const aspect = meta.width / meta.height
    let angle = 0
    // The room it takes up, also on its way from one quarter turn to the next.
    const room = () => { const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle)); return [c + s / aspect, s + c / aspect] }
    return {
      canvas, room, get angle() { return angle }, set angle(a) { angle = a },
      async show(blob) {
        const next = await upload(blob)
        if (closed) { next.destroy(); return }
        texture = next
        group = device.createBindGroup({ layout: main.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: texture.createView() }, { binding: 2, resource: linear }, { binding: 3, resource: { buffer: magnify } }] })
      },
      draw(view) {
        const ratio = Math.min(devicePixelRatio, 2), w = Math.max(1, Math.round(canvas.clientWidth * ratio)), h = Math.max(1, Math.round(canvas.clientHeight * ratio))
        if (!group) return
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
        const { x, y } = view, distance = fit(room(), w, h) / view.zoom, c = camera({ ...view, distance, angle }, w, h), [u, v] = onto(x, y, angle)
        device.queue.writeBuffer(uniform, 0, new Float32Array([...c.eye, 2 * lens / h, ...c.right, c.tx, ...c.up, c.ty, ...c.back.map(v => -v), c.back[2], aspect, w, h, 0, Math.cos(angle), Math.sin(angle), 0, 0,
          ...lookAt({ x: u, y: v, eye: c.back.map(v => v * distance), distance, aspect, slope: warpSlope(u, v), ...axes(angle) })]))
        const encoder = device.createCommandEncoder()
        passes(encoder, context.getCurrentTexture().createView(), main, group)
        device.queue.submit([encoder.finish()])
      },
      // Width of one CSS pixel on the paper, in µm.
      micron: view => 2 * lens * fit(room(), canvas.clientWidth, canvas.clientHeight) / view.zoom / canvas.clientHeight * 250000,
      spot: (view, px, py) => spot({ ...view, angle, distance: fit(room(), canvas.clientWidth, canvas.clientHeight) / view.zoom }, canvas.clientWidth, canvas.clientHeight, px, py),
      close() { closed = true; context.unconfigure(); uniform.destroy(); magnify.destroy(); texture?.destroy() },
    }
  }
  return { pane }
}
