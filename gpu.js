// Small WebGPU helpers. Pipelines are cached by source.
export async function openDevice() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('This darkroom needs WebGPU. Try a current version of Chrome or Edge.')
  const l = adapter.limits
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxTextureDimension2D: Math.min(16384, l.maxTextureDimension2D),
      maxStorageBufferBindingSize: Math.min(2 ** 29, l.maxStorageBufferBindingSize),
      maxBufferSize: Math.min(2 ** 29, l.maxBufferSize),
    },
  })
  return device
}

export function createKit(device) {
  const cache = new Map()
  const linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' })
  function pipeline(code, label) {
    if (!cache.has(code)) {
      cache.set(code, device.createComputePipeline({
        label, layout: 'auto',
        compute: { module: device.createShaderModule({ label, code }), entryPoint: 'main' },
      }))
    }
    return cache.get(code)
  }
  const resource = r => r instanceof GPUTexture ? r.createView()
    : r instanceof GPUBuffer ? { buffer: r } : r
  // Resources bind in order from 0. Pass null to skip a slot.
  function compute(encoder, label, code, resources, width, height) {
    const p = pipeline(code, label)
    const pass = encoder.beginComputePass({ label })
    pass.setPipeline(p)
    pass.setBindGroup(0, device.createBindGroup({
      layout: p.getBindGroupLayout(0),
      entries: resources.flatMap((r, binding) => r == null ? [] : [{ binding, resource: resource(r) }]),
    }))
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
    pass.end()
  }
  // Compile without blocking, so the first exposure does not stall the hand.
  const warm = list => Promise.all(list.map(async ([label, code]) => {
    if (cache.has(code)) return
    const module = device.createShaderModule({ label, code })
    const p = await device.createComputePipelineAsync({ label, layout: 'auto', compute: { module, entryPoint: 'main' } })
    if (!cache.has(code)) cache.set(code, p)
  }))
  function texture(width, height, { format = 'rgba16float', mips = 1, label, usage = 0 } = {}) {
    return device.createTexture({
      label, size: [width, height], format, mipLevelCount: mips,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | usage,
    })
  }
  function buffer(data, usage = GPUBufferUsage.STORAGE) {
    const b = device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 16) * 16), usage: usage | GPUBufferUsage.COPY_DST })
    device.queue.writeBuffer(b, 0, data)
    return b
  }
  const uniform = values => buffer(new Float32Array(values), GPUBufferUsage.UNIFORM)
  const level = (t, i, layer = 0) => t.createView({ baseMipLevel: i, mipLevelCount: 1, baseArrayLayer: layer, arrayLayerCount: 1, dimension: '2d' })

  // [1 3 3 1]² tent. A plain 2 × 2 box leaves a visible lattice when a
  // blurred view is interpolated from these levels.
  const reduceCode = `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
@group(0) @binding(2) var smp: sampler;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dest);
  if (any(id.xy >= size)) { return; }
  let texel = 1.0 / vec2f(textureDimensions(source));
  let uv = (vec2f(id.xy)+.5) / vec2f(size);
  let o = texel * .75;
  let c = textureSampleLevel(source,smp,uv+vec2f(-o.x,-o.y),0.0) + textureSampleLevel(source,smp,uv+vec2f(o.x,-o.y),0.0)
        + textureSampleLevel(source,smp,uv+vec2f(-o.x,o.y),0.0) + textureSampleLevel(source,smp,uv+vec2f(o.x,o.y),0.0);
  textureStore(dest,id.xy,c*.25);
}`
  function buildMips(encoder, t, layer = 0) {
    for (let i = 1; i < t.mipLevelCount; i++) {
      compute(encoder, 'Reduce', reduceCode, [level(t, i - 1, layer), level(t, i, layer), linear],
        Math.max(1, t.width >> i), Math.max(1, t.height >> i))
    }
  }
  const blurCode = axis => `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float,write>;
@group(0) @binding(2) var<uniform> sigma: vec4f;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(source));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  let radius = i32(ceil(sigma.x*3.2));
  var total = vec4f(0); var weight = 0.0;
  for (var i=-radius; i<=radius; i++) {
    let w = exp(-.5*f32(i*i)/(sigma.x*sigma.x));
    total += w*textureLoad(source,clamp(p+vec2i(${axis ? '0,i' : 'i,0'}),vec2i(0),size-1),0);
    weight += w;
  }
  textureStore(dest,p,total/weight);
}`
  // Gaussian of any width. Wide ones run on a reduced copy, where the kernel
  // still spans several samples. The caller interpolates the result.
  // The caller destroys what is in 'trash' in the end, and give() lets the next
  // step use one of these again: making new ones costs more than the blur.
  const take = (trash, w, h) => {
    const i = trash.free?.findIndex(t => t.width === w && t.height === h) ?? -1
    if (i >= 0) return trash.free.splice(i, 1)[0]
    const t = texture(w, h); trash.push(t); return t
  }
  const give = (trash, ...list) => { (trash.free ??= []).push(...list) }
  function blur(encoder, source, sigma, trash) {
    let input = source, s = sigma
    while (s > 5 && Math.min(input.width, input.height) > 32) {
      const half = take(trash, input.width >> 1, input.height >> 1)
      compute(encoder, 'Reduce', reduceCode, [level(input, 0), half, linear], half.width, half.height)
      if (input !== source) give(trash, input)
      s = Math.sqrt(Math.max(.25, (s * s - .75) / 4)); input = half
    }
    const u = uniform([s, 0, 0, 0]), a = take(trash, input.width, input.height), b = take(trash, input.width, input.height)
    trash.push(u)
    compute(encoder, 'Blur x', blurCode(0), [level(input, 0), a, u], a.width, a.height)
    compute(encoder, 'Blur y', blurCode(1), [a, b, u], a.width, a.height)
    give(trash, a); if (input !== source) give(trash, input)
    return b
  }
  return { warm, reduceCode, device, linear, compute, texture, buffer, uniform, level, buildMips, blur, take, give, pipeline }
}
export const mipCount = (w, h) => 1 + Math.floor(Math.log2(Math.max(w, h)))
export function halfFloats(values) {
  const f = new Float32Array(values), bits = new Uint32Array(f.buffer), out = new Uint16Array(f.length)
  for (let i = 0; i < out.length; i++) {
    const sign = bits[i] >>> 16 & 0x8000, e = (bits[i] >>> 23 & 255) - 112
    out[i] = sign | (e <= 0 ? Math.round(Math.abs(f[i]) * 16777216) : e > 30 ? 0x7bff : (e << 10) + ((bits[i] & 0x7fffff) + 4096 >>> 13))
  }
  return out
}
