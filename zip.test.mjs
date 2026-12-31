import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crc32, crcOf, createPNG, joined } from './png.js'
import { zip } from './zip.js'

const file = (name, text) => ({ name, date: new Date(2026, 11, 31, 23, 58, 4), read: async () => new Blob([text]) })
test('the checksum matches the published check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926)
})
test('every file is found again through the directory of the archive', async () => {
  const [{ blob, count }] = await Array.fromAsync(zip([file('a.png', 'first'), file('写真.png', 'second one')]))
  const v = new DataView(await blob.arrayBuffer()), bytes = new Uint8Array(v.buffer), text = (a, n) => new TextDecoder().decode(bytes.subarray(a, a + n))
  const end = v.byteLength - 22
  assert.equal(count, 2); assert.equal(v.getUint16(end + 10, true), 2)
  let at = v.getUint32(end + 16, true)
  for (const [name, body] of [['a.png', 'first'], ['写真.png', 'second one']]) {
    const n = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true)
    assert.equal(text(at + 46, n), name); assert.equal(text(local + 30, n), name)
    assert.equal(text(local + 30 + n, v.getUint32(local + 22, true)), body)
    assert.equal(v.getUint32(local + 14, true), crc32(new TextEncoder().encode(body)))
    at += 46 + n
  }
  assert.equal(at, end)
})
test('the checksum of a PNG follows from those of its chunks', async () => {
  const some = n => Uint8Array.from({ length: n }, (_, i) => i * i * 31 >> 3 & 255), whole = some(5003)
  for (const n of [0, 1, 7, 8, 4099, 5003]) assert.equal(joined(crc32(whole.subarray(0, n)), crc32(whole.subarray(n)), 5003 - n), crc32(whole))
  let seed = 5
  const png = createPNG(700, 900)
  await png.add(Uint16Array.from({ length: 700 * 900 * 4 }, () => (seed = seed * 48271 % 2147483647) & 65535))
  const blob = await png.end(), bytes = new Uint8Array(await blob.arrayBuffer())
  let read = 0
  const watched = { size: blob.size, slice: (a, b) => { read += Math.min(b, blob.size) - a; return blob.slice(a, b) } }
  assert.equal(await crcOf(watched), crc32(bytes))
  assert.ok(bytes.length > 3e6 && read < 200, 'only the ends of the chunks were read')
  // Cut short or no picture at all: then every byte counts.
  for (const b of [blob.slice(0, 2e6), new Blob(['text']), new Blob([])]) assert.equal(await crcOf(b), crc32(new Uint8Array(await b.arrayBuffer())))
})
test('files made ready together keep their order, and a failure is told', async () => {
  let open = 0, most = 0
  const slow = (n, ms) => ({ ...file(n + '.png', 'print ' + n), read: async () => { most = Math.max(most, ++open); await new Promise(r => setTimeout(r, ms)); open--; return new Blob(['print ' + n]) } })
  const steps = [], [{ blob }] = await Array.fromAsync(zip([slow(1, 30), slow(2, 5), slow(3, 1), slow(4, 9)], { step: i => steps.push(i) }))
  assert.deepEqual((await blob.text()).match(/print \d/g), ['print 1', 'print 2', 'print 3', 'print 4'])
  assert.deepEqual(steps, [0, 1, 2, 3]); assert.equal(most, 3)
  await assert.rejects(Array.fromAsync(zip([slow(1, 1), { ...slow(2, 1), read: async () => { throw Error('gone') } }, slow(3, 1)])), /gone/)
})
test('a set too large for one archive is split without losing a file', async () => {
  const list = [1, 2, 3, 4, 5].map(i => file(i + '.png', 'x'.repeat(40)))
  assert.deepEqual((await Array.fromAsync(zip(list, { limit: 150 }))).map(z => z.count), [2, 2, 1])
})
