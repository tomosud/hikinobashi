import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { crc32, createPNG } from './png.js'

// A plain reader, written apart from the writer.
async function read(blob) {
  const v = new DataView(await blob.arrayBuffer()), b = new Uint8Array(v.buffer), parts = [], names = []
  for (let at = 8; at < b.length;) {
    const n = v.getUint32(at), name = String.fromCharCode(...b.subarray(at + 4, at + 8))
    assert.equal(v.getUint32(at + 8 + n), crc32(b.subarray(at + 4, at + 8 + n)), name)
    names.push(name); if (name === 'IDAT') parts.push(b.subarray(at + 8, at + 8 + n)); at += 12 + n
  }
  const width = v.getUint32(16), height = v.getUint32(20), line = width * 6, raw = inflateSync(Buffer.concat(parts)), rows = [new Uint8Array(line)]
  assert.equal(raw.length, height * (line + 1))
  for (let y = 0; y < height; y++) {
    const kind = raw[y * (line + 1)], up = rows[y], row = new Uint8Array(line)
    for (let i = 0; i < line; i++) {
      const a = row[i - 6] ?? 0, c = up[i - 6] ?? 0, p = a + up[i] - c, far = [a, up[i], c].map(q => Math.abs(p - q))
      const guess = [0, a, up[i], (a + up[i]) >> 1, [a, up[i], c][far.indexOf(Math.min(...far))]][kind]
      row[i] = raw[y * (line + 1) + 1 + i] + guess
    }
    rows.push(row)
  }
  return { names, depth: b[24], kind: b[25], width, height, at: (x, y, c) => rows[y + 1][x * 6 + c * 2] << 8 | rows[y + 1][x * 6 + c * 2 + 1] }
}
test('every 16-bit value comes back from the file', async () => {
  const width = 61, height = 40, data = new Uint16Array(width * height * 4)
  // Smooth, noisy and plain rows, so that every kind of prediction is used.
  for (let i = 0; i < data.length; i++) { const y = i / 4 / width | 0; data[i] = y < 14 ? i * 37 + y * 900 : y < 28 ? Math.sin(i * i) * 32767 + 32768 : 65535 }
  const png = createPNG(width, height)
  for (const [a, b] of [[0, 16], [16, 32], [32, 40]]) await png.add(data.slice(a * width * 4, b * width * 4))
  const back = await read(await png.end())
  assert.deepEqual([back.width, back.height, back.depth, back.kind], [width, height, 16, 2])
  assert.deepEqual([back.names[0], back.names[1], back.names.at(-1)], ['IHDR', 'sRGB', 'IEND'])
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) assert.equal(back.at(x, y, c), data[(y * width + x) * 4 + c])
})
