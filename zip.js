// Collect files in ZIP archives without compressing them: a PNG does not get
// smaller. Contents stay as blobs, so even hundreds of prints need little
// memory. A plain ZIP ends at 4 GB, therefore large sets become several.
const table = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n })
export function crc32(bytes, crc = 0) {
  crc = ~crc
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ crc >>> 8
  return ~crc >>> 0
}
const part = 8 << 20
async function checksum(blob) {
  let crc = 0
  for (let at = 0; at < blob.size; at += part) crc = crc32(new Uint8Array(await blob.slice(at, at + part).arrayBuffer()), crc)
  return crc
}
function header(central, name, { crc, size, date, at }) {
  const h = new DataView(new ArrayBuffer(central ? 46 : 30))
  let p = 0
  const two = v => { h.setUint16(p, v, true); p += 2 }, four = v => { h.setUint32(p, v, true); p += 4 }
  four(central ? 0x02014b50 : 0x04034b50)
  if (central) two(20)
  two(20); two(0x800); two(0) // version, UTF-8 names, stored
  two(date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1)
  two(Math.max(0, date.getFullYear() - 1980) << 9 | date.getMonth() + 1 << 5 | date.getDate())
  four(crc); four(size); four(size); two(name.length); two(0)
  if (central) { two(0); two(0); two(0); four(0); four(at) }
  return h.buffer
}

// list: { name, date, read: async () => blob }. Yields { blob, count } per archive.
export async function* zip(list, { limit = 2 ** 31, step } = {}) {
  let parts = [], central = [], at = 0, count = 0
  const close = () => {
    const size = central.reduce((t, c) => t + c.byteLength, 0), end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true)
    end.setUint32(12, size, true); end.setUint32(16, at, true)
    const done = { blob: new Blob([...parts, ...central, end.buffer], { type: 'application/zip' }), count }
    parts = []; central = []; at = 0; count = 0
    return done
  }
  for (const [i, f] of list.entries()) {
    step?.(i)
    const blob = await f.read(), name = new TextEncoder().encode(f.name)
    if (count && at + blob.size > limit) yield close()
    const entry = { crc: await checksum(blob), size: blob.size, date: f.date, at }
    parts.push(header(false, name, entry), name, blob)
    central.push(header(true, name, entry), name)
    at += 30 + name.length + blob.size; count++
  }
  if (count) yield close()
}
