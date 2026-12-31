// Writes PNG files of 16 bits per channel. A canvas can only write 8. Also runs
// as a worker, so that packing a large print never holds up the picture.
const table = new Uint32Array(2048)
for (let i = 0; i < 2048; i++) {
  let n = i < 256 ? i : table[i - 256]
  if (i < 256) for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1
  else n = table[n & 255] ^ n >>> 8
  table[i] = n
}
// Eight bytes in one step, from eight tables.
export function crc32(bytes, crc = 0) {
  crc = ~crc
  let i = 0
  for (const end = bytes.length - 7; i < end; i += 8) {
    crc ^= bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16 | bytes[i + 3] << 24
    crc = table[1792 + (crc & 255)] ^ table[1536 + (crc >>> 8 & 255)] ^ table[1280 + (crc >>> 16 & 255)] ^ table[1024 + (crc >>> 24)] ^
      table[768 + bytes[i + 4]] ^ table[512 + bytes[i + 5]] ^ table[256 + bytes[i + 6]] ^ table[bytes[i + 7]]
  }
  for (; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ crc >>> 8
  return ~crc >>> 0
}
// Checksums are remainders of polynomials. So those of two pieces give the one
// of both together, without their bytes: the first is moved on by the length
// of the second.
function times(a, b) {
  let sum = 0
  for (let bit = 0x80000000; bit; bit >>>= 1) { if (a & bit) sum ^= b; b = b & 1 ? 0xedb88320 ^ b >>> 1 : b >>> 1 }
  return sum >>> 0
}
const powers = [0x00800000] // one byte on, two, four and so on
for (let i = 1; i < 40; i++) powers.push(times(powers[i - 1], powers[i - 1]))
export function joined(first, second, length) {
  for (let i = 0; length; i++, length = Math.floor(length / 2)) if (length % 2) first = times(powers[i], first)
  return (first ^ second) >>> 0
}
// Checksum of a whole file. Every chunk of a PNG brings the one of its content
// along, so a file written below needs only a few bytes for each megabyte.
// Files of many small chunks, as a canvas writes them, are read in full.
export async function crcOf(blob) {
  const read = async (from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer())
  const word = (b, i) => new DataView(b.buffer).getUint32(i)
  let b = await read(0, 16)
  if (b.length === 16 && word(b, 0) === 0x89504e47 && word(b, 4) === 0x0d0a1a0a) {
    let crc = crc32(b.subarray(0, 12)), at = 8, size = word(b, 8), name = word(b, 12)
    for (;;) {
      const next = at + 12 + size, last = next >= blob.size
      if (next > blob.size || name === 0x49444154 && size < 1 << 17 && at < 1 << 17) break
      // The checksum of this chunk, then length and name of the next.
      b = await read(next - 4, next + 8)
      if (!last && b.length < 12) break
      crc = crc32(b.subarray(0, last ? 4 : 8), joined(crc, word(b, 0), size + 4))
      if (last) return crc
      at = next; size = word(b, 4); name = word(b, 8)
    }
  }
  let crc = 0
  for (let at = 0; at < blob.size; at += 8 << 20) crc = crc32(await read(at, at + (8 << 20)), crc)
  return crc
}
function chunk(name, body) {
  const b = new Uint8Array(12 + body.length), v = new DataView(b.buffer)
  v.setUint32(0, body.length)
  for (let i = 0; i < 4; i++) b[4 + i] = name.charCodeAt(i)
  b.set(body, 8); v.setUint32(8 + body.length, crc32(b.subarray(4, 8 + body.length)))
  return b
}
const wide = 6 // bytes in a pixel
const size = Uint8Array.from({ length: 256 }, (_, i) => Math.min(i, 256 - i)) // of a difference, whatever its sign

// Of the pixels to the left, above and between: the one nearest to a + b − c.
function nearest(a, b, c) {
  const p = Math.abs(b - c), q = Math.abs(a - c), r = Math.abs(a + b - 2 * c)
  return p <= q && p <= r ? a : q <= r ? b : c
}
// add() takes whole rows as [red, green, blue, unused] in 16 bits, top first.
export function createPNG(width, height) {
  const head = new Uint8Array(13), v = new DataView(head.buffer), bytes = width * wide
  v.setUint32(0, width); v.setUint32(4, height); head.set([16, 2, 0, 0, 0], 8)
  const packer = new CompressionStream('deflate'), writer = packer.writable.getWriter()
  const packed = (async () => {
    const list = [], reader = packer.readable.getReader()
    let held = [], total = 0
    const flush = () => {
      const all = new Uint8Array(total); let at = 0
      for (const part of held) { all.set(part, at); at += part.length }
      list.push(chunk('IDAT', all)); held = []; total = 0
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      held.push(value); total += value.length
      if (total > 1 << 20) flush()
    }
    if (total) flush()
    return list
  })()
  // The row and the one above begin with an empty pixel.
  let above = new Uint8Array(bytes + wide), row = new Uint8Array(bytes + wide)
  async function add(pixels) {
    const rows = pixels.length / 4 / width, out = new Uint8Array(rows * (bytes + 1))
    for (let y = 0; y < rows; y++) {
      for (let x = 0, from = y * width * 4, to = wide; x < width; x++, from += 4) for (let c = 0; c < 3; c++) {
        const value = pixels[from + c]
        row[to++] = value >> 8; row[to++] = value & 255
      }
      // Take the prediction which leaves the smallest differences, judged by one
      // pixel in five. Whichever it is, nothing is lost.
      let c1 = 0, c2 = 0, c3 = 0, c4 = 0
      for (let i = wide; i < bytes + wide; i += i % wide === wide - 1 ? 4 * wide + 1 : 1) {
        const now = row[i], a = row[i - wide], b = above[i], c = above[i - wide]
        c1 += size[now - a & 255]; c2 += size[now - b & 255]; c3 += size[now - (a + b >> 1) & 255]; c4 += size[now - nearest(a, b, c) & 255]
      }
      const least = Math.min(c1, c2, c3, c4), kind = least === c1 ? 1 : least === c2 ? 2 : least === c3 ? 3 : 4
      let to = y * (bytes + 1); out[to++] = kind
      if (kind === 1) for (let i = wide; i < bytes + wide; i++) out[to++] = row[i] - row[i - wide]
      else if (kind === 2) for (let i = wide; i < bytes + wide; i++) out[to++] = row[i] - above[i]
      else if (kind === 3) for (let i = wide; i < bytes + wide; i++) out[to++] = row[i] - (row[i - wide] + above[i] >> 1)
      else for (let i = wide; i < bytes + wide; i++) out[to++] = row[i] - nearest(row[i - wide], above[i], above[i - wide]);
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
    if (kind === 1) for (let i = wide; i < bytes; i++) data[row + i] += data[row + i - wide]
    else if (kind === 2) { if (y) for (let i = 0; i < bytes; i++) data[row + i] += data[over + i] }
    else if (kind) for (let i = 0; i < bytes; i++) {
      const a = i < wide ? 0 : data[row + i - wide], b = y ? data[over + i] : 0
      if (kind === 3) data[row + i] += a + b >> 1
      else data[row + i] += nearest(a, b, i < wide || !y ? 0 : data[over + i - wide])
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
      if (data.sum) postMessage({ blob: data.sum, crc: await crcOf(data.sum) })
      else if (data.turn) postMessage({ blob: await turnPNG(data.blob, data.turn) })
      else if (data.width) png = createPNG(data.width, data.height)
      else if (data.rows) await png.add(new Uint16Array(data.rows))
      else postMessage({ blob: await png.end() })
    }).catch(error => postMessage({ error: String(error) }))
  }
}
