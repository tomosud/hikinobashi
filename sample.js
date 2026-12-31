// The photograph loaded at first: an alpine lake at first light, ray marched in
// linear light. Being scene-referred, it needs no tone restoration. This takes
// some seconds, so photos/lake.webp holds the result: 255 even steps of
// brightness, 1/32 stop each, from 'dark' to 'light', packed without loss.
const dark = .0138, light = 3.46
const code = /* wgsl */`
@group(0) @binding(0) var dest: texture_storage_2d<rgba32float,write>;
@group(0) @binding(1) var<uniform> tile: vec4u;
const SUN = vec3f(-.7433,.2230,.6307);
fn hash(p: vec2i) -> f32 {
  var n = (bitcast<u32>(p.x)*1597334677u) ^ (bitcast<u32>(p.y)*3812015801u); n = (n^(n>>15u))*2246822519u; n = (n^(n>>13u))*3266489917u; n ^= n>>16u;
  return f32(n>>8u)/16777216.0;
}
fn noised(p: vec2f) -> vec3f {
  let i = vec2i(floor(p)); let f = fract(p);
  let u = f*f*f*(f*(f*6.0-15.0)+10.0); let du = 30.0*f*f*(f*(f-2.0)+1.0);
  let a = hash(i); let b = hash(i+vec2i(1,0)); let c = hash(i+vec2i(0,1)); let d = hash(i+vec2i(1,1));
  let k = a-b-c+d;
  return vec3f(a+(b-a)*u.x+(c-a)*u.y+k*u.x*u.y,du*(vec2f(b-a,c-a)+k*u.yx));
}
fn fbm(q: vec2f, n: i32) -> f32 { var p = q; var s = 0.0; var a = .5; for (var i=0; i<n; i++) { s += a*noised(p).x; p = mat2x2f(1.6,1.2,-1.2,1.6)*p; a *= .5; } return s; }
// Sharp ridges between smoothed valleys: detail fades where slopes add up.
fn ground(x: vec2f, n: i32) -> f32 {
  var p = x*.00042+vec2f(3.7,8.15); var a = 0.0; var b = 1.0; var d = vec2f(0);
  for (var i=0; i<n; i++) {
    let v = noised(p); d += v.yz*b; a += b*v.x/(1.0+dot(d,d)); b *= .5; p = mat2x2f(1.6,1.2,-1.2,1.6)*p;
  }
  let far = smoothstep(500.0,3600.0,x.y+260.0*sin(x.x*.0011));
  let peak = 1.0+.75*exp(-pow((x.x-520.0)/900.0,2.0)-pow((x.y-4700.0)/1100.0,2.0));
  let shore = 95.0*smoothstep(340.0,900.0,abs(x.x+90.0*sin(x.y*.004)+40.0)*(1.0+900.0/(x.y+500.0))-220.0);
  return a*mix(120.0,1250.0,far)*peak-118.0-330.0*far*(1.0-smoothstep(2200.0,3700.0,x.y))+shore;
}
fn normal(p: vec2f, t: f32) -> vec3f {
  let e = max(.12,t*.00035);
  return normalize(vec3f(ground(p-vec2f(e,0),13)-ground(p+vec2f(e,0),13),2.0*e,ground(p-vec2f(0,e),13)-ground(p+vec2f(0,e),13)));
}
fn march(o: vec3f, d: vec3f, start: f32, stop: f32) -> f32 {
  var t = start;
  for (var i=0; i<300; i++) {
    let p = o+d*t; let h = p.y-ground(p.xz,select(9,7,t > 2500.0));
    if (h < .0006*t) { return t; }
    t += max(h*.4,.0012*t); if (t > stop || p.y > 2100.0) { return 1e9; }
  }
  return t; // skimming a ridge

}
fn shadow(o: vec3f) -> f32 {
  var s = 1.0; var t = 12.0;
  for (var i=0; i<54; i++) { let p = o+SUN*t; let h = p.y-ground(p.xz,7); s = min(s,18.0*h/t); if (s < .003 || p.y > 2100.0) { break; } t += clamp(h*.6,10.0,160.0); }
  return smoothstep(0.0,1.0,s);
}
fn sky(d: vec3f) -> vec3f {
  let y = max(d.y,0.0); let s = max(0.0,dot(d,SUN));
  var c = mix(vec3f(.62,.50,.42),vec3f(.115,.205,.40),1.0-exp(-y*4.6));
  c = mix(c,vec3f(1.45,.78,.36),.62*exp(-y*8.5)*pow(s*.5+.5,3.0));
  c += vec3f(1.5,.85,.42)*pow(s,24.0)*.55+vec3f(5.0,3.4,2.0)*pow(s,700.0);
  if (d.y > .015) {
    let q = d.xz/(d.y+.11);
    let w = vec2f(fbm(q*1.3+4.0,4),fbm(q*1.3+19.0,4));
    let v = fbm(q*vec2f(.9,2.1)+w*1.5+2.0,8); let light = fbm(q*vec2f(.9,2.1)+w*1.5+2.0+SUN.xz*.16,6);
    let m = smoothstep(.47,.80,v)*smoothstep(.015,.17,d.y);
    let lit = mix(vec3f(.29,.27,.32),vec3f(2.2,1.32,.86),clamp((v-light)*3.4+.34,0.0,1.0)*(.45+.55*pow(s*.5+.5,2.0)));
    c = mix(c,lit,m*.78);
  }
  return c;
}
fn haze(c: vec3f, d: vec3f, t: f32, y: f32) -> vec3f {
  let s = pow(max(0.0,dot(d,SUN)),6.0);
  let a = 1.0-exp(-vec3f(.000030,.000042,.000066)*t*(.45+1.7*exp(-max(y,0.0)*.0042)));
  return mix(c,mix(vec3f(.33,.36,.45),vec3f(1.25,.76,.44),s),a);
}
fn land(o: vec3f, d: vec3f, t: f32) -> vec3f {
  let p = o+d*t; let n = normal(p.xz,t); let detail = fbm(p.xz*.19,5);
  var albedo = mix(vec3f(.135,.118,.105),vec3f(.225,.198,.178),fbm(p.xz*vec2f(.011,.02)+p.y*.013,6))*(.62+.75*detail);
  let meadow = smoothstep(.72,.90,n.y+.12*(detail-.5))*(1.0-smoothstep(120.0,330.0,p.y+130.0*(fbm(p.xz*.008,4)-.5)));
  albedo = mix(albedo,mix(vec3f(.075,.082,.030),vec3f(.17,.132,.052),detail),meadow);
  let wood = smoothstep(.40,.56,fbm(p.xz*.0075+7.0,5))*smoothstep(.55,.78,n.y)*(1.0-smoothstep(150.0,290.0,p.y))*smoothstep(2.0,9.0,p.y);
  albedo = mix(albedo,vec3f(.020,.029,.014)*(.5+1.3*fbm(p.xz*.42,4)),wood*.93);
  let snow = smoothstep(330.0,520.0,p.y+260.0*(fbm(p.xz*.006,6)-.5))*smoothstep(.46,.68,n.y+.20*(fbm(p.xz*.045,5)-.5));
  albedo = mix(albedo,vec3f(.80,.83,.88),snow);
  albedo *= mix(1.0,.45,1.0-smoothstep(.0,3.0,p.y));
  let sun = max(0.0,dot(n,SUN))*shadow(p+n*2.0); let up = .5+.5*n.y;
  var c = albedo*(vec3f(6.4,3.75,1.9)*sun+vec3f(.24,.31,.46)*up*(.65+.35*detail)+vec3f(.20,.14,.10)*max(0.0,dot(n,normalize(vec3f(-SUN.x,.1,-SUN.z)))));
  return haze(c,d,t,p.y);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(tile.zw); let q = id.xy+vec2u(0,tile.x);
  if (any(q >= tile.zw)) { return; }
  let o = vec3f(-40,17,-420); var total = vec3f(0);
  for (var s=0; s<4; s++) {
    let j = vec2f(f32(s&1)*.5+.125+f32(s>>1)*.25,f32(s>>1)*.5+.375-f32(s&1)*.25);
    let u = ((vec2f(q)+j)*2.0-size)/size.y;
    let d = normalize(vec3f(u.x+.055,-u.y+.235,2.25));
    let water = select(1e9,-o.y/d.y,d.y < -1e-4);
    let t = march(o,d,8.0,min(water,14000.0)); var c: vec3f;
    if (t < 1e8) { c = land(o,d,t); }
    else if (water < 9000.0) {
      let p = o+d*water; let e = .02+water*.0009; let f = 1.0/(1.0+water*.0035);
      let w = p.xz*vec2f(.10,.34); let a = fbm(w,6);
      let n = normalize(vec3f((a-fbm(w+vec2f(e*.1,0),6))/e*.055*f,1.0,(a-fbm(w+vec2f(0,e*.34),6))/e*.075*f));
      var r = reflect(d,n); r.y = max(r.y,.004); let h = p+vec3f(0,.05,0);
      let k = march(h,r,3.0,12000.0);
      var m = sky(r); if (k < 1e8) { m = land(h,r,k); }
      let fresnel = .02+.98*pow(1.0-max(0.0,dot(-d,n)),5.0);
      let depth = clamp(-ground(p.xz,8)*.10,0.0,1.0);
      c = haze(mix(mix(vec3f(.055,.062,.040),vec3f(.010,.026,.030),depth),m,clamp(fresnel*1.05,0.0,.94)),d,water,0.0);
    } else { c = sky(d); }
    total += min(c,vec3f(40));
  }
  textureStore(dest,q,vec4f(total*.25*.82,1));
}`
async function march(device) {
  const width = 3072, height = 2048, rows = 128
  const texture = device.createTexture({ label: 'Lake at first light', size: [width, height], format: 'rgba32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING })
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } })
  const tile = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: texture.createView() }, { binding: 1, resource: { buffer: tile } }] })
  // In slices, so a slow GPU never blocks long enough to be reset.
  for (let y = 0; y < height; y += rows) {
    device.queue.writeBuffer(tile, 0, new Uint32Array([y, 0, width, height]))
    const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass()
    pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.dispatchWorkgroups(width / 8, rows / 8); pass.end()
    device.queue.submit([encoder.finish()])
    if (y % 512 === 384) await device.queue.onSubmittedWorkDone()
  }
  tile.destroy()
  return { texture, width, height, linear: true }
}
const unpackCode = `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba32float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dest))) { return; }
  textureStore(dest,id.xy,vec4f(${dark}*exp2(textureLoad(source,id.xy,0).rgb*${Math.log2(light / dark)}),1));
}`
async function unpack({ device, compute }) {
  const answer = await fetch(new URL('./photos/lake.webp', import.meta.url), { cache: 'no-cache' })
  if (!answer.ok) throw new Error('No sample photo: ' + answer.status)
  const image = await createImageBitmap(await answer.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const { width, height } = image, size = [width, height], use = GPUTextureUsage
  const packed = device.createTexture({ size, format: 'rgba8unorm', usage: use.TEXTURE_BINDING | use.COPY_DST | use.RENDER_ATTACHMENT })
  const texture = device.createTexture({ label: 'Lake at first light', size, format: 'rgba32float', usage: use.TEXTURE_BINDING | use.STORAGE_BINDING })
  device.queue.copyExternalImageToTexture({ source: image }, { texture: packed }, size); image.close()
  const encoder = device.createCommandEncoder()
  compute(encoder, 'Unpack', unpackCode, [packed, texture], width, height)
  device.queue.submit([encoder.finish()])
  packed.destroy()
  return { texture, width, height, linear: true }
}
export const sample = kit => unpack(kit).catch(error => { console.warn(error); return march(kit.device) })
