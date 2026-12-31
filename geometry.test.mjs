import assert from 'node:assert/strict'
import test from 'node:test'
import { deform } from './geometry.js'

function near(actual, expected, tolerance = 1e-10) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} expected ${expected}`)
}

const edges = [[0, 0.5], [1, 0.5], [0.5, 0], [0.5, 1]]
const corners = [[0, 0], [0, 1], [1, 0], [1, 1]]

test('flat paper preserves the full grid regardless of the previous anchor', () => {
  for (const anchor of [...edges, ...corners]) {
    for (let i = 0; i <= 10; i++) {
      for (let j = 0; j <= 10; j++) {
        const u = i / 10
        const v = j / 10
        assert.deepEqual(deform(u, v, 0.2, [...anchor, 0, 0]), [u, v, 0, 1])
      }
    }
  }
})

test('tilt fixes the entire opposite edge and rigidly rotates the sheet', () => {
  for (const [u, v] of edges) {
    const bend = [u, v, 0, 0.8]
    const aspect = 2.5
    const [x, y, z, cosine] = deform(u, v, aspect, bend)
    assert.ok(z > 0 && cosine > 0 && cosine < 1)
    const span = u === 0.5 ? 1 / aspect : 1
    near(Math.hypot(x + u - 1, (y + v - 1) / aspect, z), span)
    for (const t of [0, 0.25, 0.5, 1]) {
      const pivotU = u === 0.5 ? t : 1 - u
      const pivotV = v === 0.5 ? t : 1 - v
      assert.deepEqual(deform(pivotU, pivotV, aspect, bend), [pivotU, pivotV, 0, cosine])
      const middle = deform(0.5 * (pivotU + u), 0.5 * (pivotV + v), aspect, bend)
      near(middle[0], (x + pivotU) / 2)
      near(middle[1], (y + pivotV) / 2)
      near(middle[2], z / 2)
      near(middle[3], cosine)
    }
  }
})

test('shallow curl leaves the center flat and lifts only the selected edge or corner', () => {
  for (const anchor of [...edges, ...corners]) {
    const bend = [...anchor, .25, 0]
    assert.deepEqual(deform(0.5, 0.5, 1.5, bend), [0.5, 0.5, 0, 1])
    for (const [u, v] of corners) {
      const point = deform(u, v, 1.5, bend)
      if (anchor.every((a, i) => a === 0.5 || a === [u, v][i])) {
        assert.ok(point[2] > 0 && point[3] > 0 && point[3] < 1)
        assert.ok(point[0] >= 0 && point[0] <= 1 && point[1] >= 0 && point[1] <= 1)
      } else {
        assert.deepEqual(point, [u, v, 0, 1])
      }
    }
  }
})

test('corner curl follows a physical diagonal on a rectangular paper', () => {
  const [x, y] = deform(1, 1, 3, [1, 1, 1, 0])
  near(1 - x, (1 - y) / 3)
})

test('curl preserves arc length and joins the flat part tangentially', () => {
  const bend = [0.5, 1, 1, 0]
  const aspect = 0.25
  const step = 1e-6
  for (const v of [0.22, 0.7, 0.9, 1]) {
    const [, y, z, cosine] = deform(0.5, v, aspect, bend)
    const [, prevY, prevZ] = deform(0.5, v - step, aspect, bend)
    const dy = (y - prevY) / step
    const dz = (z - prevZ) * aspect / step
    near(Math.hypot(dy, dz), 1, 1e-8)
    near(dy, cosine, 2e-6)
    if (v === 0.22) near(dz, 0)
  }
})

test('deep curl reaches beyond the centre while leaving a stable base',()=>{
  for(const anchor of [...edges,...corners]){
    const bend=[...anchor,1,0]
    assert.ok(deform(.5,.5,1,bend)[2]>0)
    assert.equal(deform(1-anchor[0],1-anchor[1],1,bend)[2],0)
    assert.ok(deform(...anchor,1,bend)[3]>0)
  }
})
