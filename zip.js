// Collect files in ZIP archives without compressing them: a PNG does not get
// smaller. Contents stay as blobs, so even hundreds of prints need little
// memory. Large sets become several archives of about 1 GB, and each is handed on
// as soon as it is full, so the first does not wait for the last.
import { crcOf } from './png.js'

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
// Several files are made ready at a time, and leave in their order.
export async function* zip(list, { limit = 2 ** 30, step, sum = crcOf, ahead = 3 } = {}) {
  let parts = [], central = [], at = 0, count = 0
  const close = () => {
    const size = central.reduce((t, c) => t + c.byteLength, 0), end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true)
    end.setUint32(12, size, true); end.setUint32(16, at, true)
    const done = { blob: new Blob([...parts, ...central, end.buffer], { type: 'application/zip' }), count }
    parts = []; central = []; at = 0; count = 0
    return done
  }
  const ready = async f => { const blob = await f.read(); return [blob, await sum(blob)] }, begun = []
  for (const [i, f] of list.entries()) {
    step?.(i)
    while (begun.length < Math.min(list.length, i + ahead)) { const next = ready(list[begun.length]); next.catch(() => {}); begun.push(next) }
    const [blob, crc] = await begun[i], name = new TextEncoder().encode(f.name)
    begun[i] = null
    if (count && at + blob.size > limit) yield close()
    const entry = { crc, size: blob.size, date: f.date, at }
    parts.push(header(false, name, entry), name, blob)
    central.push(header(true, name, entry), name)
    at += 30 + name.length + blob.size; count++
  }
  if (count) yield close()
}
