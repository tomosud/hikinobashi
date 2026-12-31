import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countTones, curveStrength, usual } from './tone.js'

// One scene of smoothly falling highlights, seen through different curves.
const encode = v => Math.min(255, Math.floor(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055) + .5))
const shot = curve => {
  const data = new Uint8ClampedArray(40000 * 4)
  for (let i = 0; i < 40000; i++) data.fill(encode(Math.min(1, curve(.05 * 2 ** (8 * i / 40000)))), i * 4, i * 4 + 3)
  return curveStrength(countTones(data))
}
test('a hard limit and a soft shoulder are told apart', () => {
  const s = .18 ** 1.35 * (1.06 / .18 - 1)
  const hard = shot(x => x), soft = shot(x => .98 * x ** 1.35 / (x ** 1.35 + s))
  assert.ok(hard < .15, String(hard)); assert.ok(soft > .9, String(soft))
})
test('a photograph without bright tones gets the usual camera curve', () => {
  assert.equal(shot(x => x / 40), usual)
})
