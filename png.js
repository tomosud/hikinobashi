// Writes PNG files of 16 bits per channel. A canvas can only write 8. Also runs
// as a worker, so that packing a large print never holds up the picture.
const table = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n })
export function crc32(bytes, crc = 0) {
  crc = ~crc
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ crc >>> 8
  return ~crc >>> 0
}
function chunk(name, body) {
  const b = new Uint8Array(12 + body.length), v = new DataView(b.buffer)
  v.setUint32(0, body.length)
  for (let i = 0; i < 4; i++) b[4 + i] = name.charCodeAt(i)
  b.set(body, 8); v.setUint32(8 + body.length, crc32(b.subarray(4, 8 + body.length)))
  return b
}
const wide = 6 // bytes in a pixel

// add() takes whole rows as [red, green, blue, unused] in 16 bits, top first.
export function createPNG(width, height) {
  const head = new Uint8Array(13), v = new DataView(head.buffer), bytes = width * wide
  v.setUint32(0, width); v.setUint32(4, height); head.set([16, 2, 0, 0, 0], 8)
  const packer = new CompressionStream('deflate'), writer = packer.writable.getWriter()
  const packed = (async () => {
    const list = [], reader = packer.readable.getReader()
    let held = [], size = 0
    const flush = () => {
      const all = new Uint8Array(size); let at = 0
      for (const part of held) { all.set(part, at); at += part.length }
      list.push(chunk('IDAT', all)); held = []; size = 0
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      held.push(value); size += value.length
      if (size > 1 << 20) flush()
    }
    if (size) flush()
    return list
  })()
  // The row and the one above begin with an empty pixel.
  let above = new Uint8Array(bytes + wide), row = new Uint8Array(bytes + wide)
  const tries = [1, 2, 3, 4].map(kind => { const t = new Uint8Array(bytes + 1); t[0] = kind; return t })
  const [sub, up, mean, paeth] = tries
  async function add(pixels) {
    const rows = pixels.length / 4 / width, out = new Uint8Array(rows * (bytes + 1))
    for (let y = 0; y < rows; y++) {
      for (let x = 0, from = y * width * 4, to = wide; x < width; x++, from += 4) for (let c = 0; c < 3; c++) {
        const value = pixels[from + c]
        row[to++] = value >> 8; row[to++] = value & 255
      }
      // Keep the prediction which leaves the smallest differences.
      const cost = [0, 0, 0, 0]
      for (let i = wide, o = 1; o <= bytes; i++, o++) {
        const now = row[i], a = row[i - wide], b = above[i], c = above[i - wide]
        const p = b - c, q = a - c, r = p + q, pa = p < 0 ? -p : p, pb = q < 0 ? -q : q, pc = r < 0 ? -r : r
        const s0 = sub[o] = now - a, s1 = up[o] = now - b, s2 = mean[o] = now - (a + b >> 1), s3 = paeth[o] = now - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
        const n = v => (v = v << 24 >> 24) < 0 ? -v : v
        cost[0] += n(s0); cost[1] += n(s1); cost[2] += n(s2); cost[3] += n(s3)
      }
      out.set(tries[cost.indexOf(Math.min(...cost))], y * (bytes + 1));
      [above, row] = [row, above]
    }
    await writer.write(out)
  }
  async function end() {
    await writer.close()
    return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('sRGB', new Uint8Array([1])),
      ...await packed, chunk('IEND', new Uint8Array(0))], { type: 'image/png' })
  }
  return { add, end }
}

// Turn a file written above by quarters, clockwise. Nothing is lost.
export async function turnPNG(blob, quarter) {
  const file = new Uint8Array(await blob.arrayBuffer()), v = new DataView(file.buffer)
  const width = v.getUint32(16), height = v.getUint32(20), parts = []
  if (file[24] !== 16 || file[25] !== 2 || file[28]) throw Error('Not a 16-bit colour file')
  for (let at = 8; at < file.length; at += 12 + v.getUint32(at)) if (v.getUint32(at + 4) === 0x49444154) parts.push(file.subarray(at + 8, at + 8 + v.getUint32(at)))
  const bytes = width * wide, data = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
  // Undo the predictions in place. Every row begins with its kind.
  for (let y = 0; y < height; y++) {
    const row = y * (bytes + 1) + 1, kind = data[row - 1], over = row - bytes - 1
    for (let i = 0; i < bytes; i++) {
      const a = i < wide ? 0 : data[row + i - wide], b = y ? data[over + i] : 0
      if (kind === 1) data[row + i] += a
      else if (kind === 2) data[row + i] += b
      else if (kind === 3) data[row + i] += a + b >> 1
      else if (kind === 4) {
        const c = i < wide || !y ? 0 : data[over + i - wide], p = b - c, q = a - c, pa = Math.abs(p), pb = Math.abs(q), pc = Math.abs(p + q)
        data[row + i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
    }
  }
  const q = (quarter % 4 + 4) % 4, [w, h] = q % 2 ? [height, width] : [width, height], png = createPNG(w, h)
  // Where row y of the turned picture begins in the file, and the way from pixel to pixel.
  const line = bytes + 1, step = [wide, -line, -wide, line][q]
  const start = y => 1 + [y * line, (height - 1) * line + y * wide, (height - 1 - y) * line + (width - 1) * wide, (width - 1 - y) * wide][q]
  for (let y = 0; y < h; y += 256) {
    const n = Math.min(256, h - y), out = new Uint16Array(w * n * 4)
    for (let j = 0, to = 0; j < n; j++) for (let x = 0, from = start(y + j); x < w; x++, to += 4, from += step) {
      for (let c = 0; c < 3; c++) out[to + c] = data[from + 2 * c] << 8 | data[from + 2 * c + 1]
    }
    await png.add(out)
  }
  return png.end()
}

if (globalThis.DedicatedWorkerGlobalScope && self instanceof DedicatedWorkerGlobalScope) {
  let png, last = Promise.resolve()
  onmessage = ({ data }) => {
    last = last.then(async () => {
      if (data.turn) postMessage({ blob: await turnPNG(data.blob, data.turn) })
      else if (data.width) png = createPNG(data.width, data.height)
      else if (data.rows) await png.add(new Uint16Array(data.rows))
      else postMessage({ blob: await png.end() })
    }).catch(error => postMessage({ error: String(error) }))
  }
}
