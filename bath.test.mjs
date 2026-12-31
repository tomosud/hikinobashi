import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hang, Sheet, trays } from './bath.js'

test('a hanging sheet keeps its length and never goes through the bottom', () => {
  for (const [z, slope, bend] of [[.34, .3, .34], [.05, .3, .34], [-.03, .1, .1], [-.07, 0, 0], [.1, 0, .34]]) {
    let last = hang(0, z, slope, bend), length = 0
    for (let i = 1; i <= 2000; i++) {
      const p = hang(i / 2000, z, slope, bend)
      length += Math.hypot(p[0] - last[0], p[1] - last[1])
      assert.ok(p[1] >= -trays.depth - 1e-9 && p[1] <= last[1] + 1e-9)
      last = p
    }
    assert.ok(Math.abs(length - 1) < 1e-4, `${length}`)
  }
})
const run = (s, seconds, each) => { for (let i = 0; i < seconds * 240; i++) { each?.(i / 240); s.step() } }
// When does each side of the sheet go under in the stop bath?
const under = (s, seconds, each) => {
  const first = {}
  run(s, seconds, t => {
    each?.(t)
    for (const [k, p] of [['left', [-.5, 0]], ['middle', [0, 0]], ['right', [.5, 0]]]) {
      const [x, , z] = s.point(...p)
      if (z < 0 && Math.abs(x - trays.gap) < .585) first[k] ??= t; else delete first[k]
    }
  })
  return first
}
test('the button carries the sheet over quickly and evenly, clear of the walls', () => {
  const s = new Sheet(1.5)
  s.carry(1)
  let low = 1
  const t = under(s, 4, () => { for (let u = -.5; u <= .5; u += .05) { const [x, , z] = s.point(u, 0); if (x > .6 && x < trays.gap - .6) low = Math.min(low, z) } })
  assert.ok(s.lying && s.drowned)
  assert.ok(low > trays.rim * .6, `wall ${low}`)
  assert.ok(Math.abs(t.left - t.right) < .2, JSON.stringify(t))
  assert.ok(Math.max(t.left, t.right) < 2.2, JSON.stringify(t))
})
test('a slow dip wets the free side long before the side in your hand', () => {
  const s = new Sheet(1.5)
  s.grab(-.45, 0)
  const t = under(s, 9, t => s.aim(-.45 + trays.gap * Math.min(1, t / 6), 0))
  assert.ok(t.left - t.right > .9, JSON.stringify(t))
  assert.ok(s.drowned)
})
test('the point you hold stays under the pointer', () => {
  const s = new Sheet(.7)
  s.grab(.3, .55); s.aim(.8, .3); run(s, 2)
  const [x, y] = s.point(.3, .55)
  assert.ok(Math.hypot(x - .8, y - .3) < 2e-3)
})
test('letting go puts the sheet into the nearest tray', () => {
  for (const [x, tray] of [[.2, 0], [1.2, 1]]) {
    const s = new Sheet(1.5)
    s.grab(-.4, .1); s.aim(x - .4, .1); run(s, 1.5); s.release(); run(s, 3)
    assert.equal(s.tray, tray); assert.ok(s.lying)
    assert.deepEqual(s.point(0, 0).map(v => +v.toFixed(6)), [tray * trays.gap, 0, -trays.depth])
  }
})
test('lowering the hand guides a sheet held off centre into the tray', () => {
  for (const [dx, dy] of [[-.25, 0], [.22, .1], [0, -.2], [-.15, .2]]) {
    const s = new Sheet(1.5)
    s.grab(-.48, 0)
    const t = under(s, 9, t => {
      s.aim(trays.gap - .48 + dx, Math.min(1, t) * dy)
      if (t > 2 && t < 6) s.lift(-.03 * 3 / 240)
    })
    assert.ok(s.drowned, `${dx} ${dy}`)
    assert.ok(t.left - t.right > .4, JSON.stringify(t))
  }
})
