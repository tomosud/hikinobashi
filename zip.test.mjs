import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crc32 } from './png.js'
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
test('a set too large for one archive is split without losing a file', async () => {
  const list = [1, 2, 3, 4, 5].map(i => file(i + '.png', 'x'.repeat(40)))
  assert.deepEqual((await Array.fromAsync(zip(list, { limit: 150 }))).map(z => z.count), [2, 2, 1])
})
