import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stamp } from './stamp.mjs'

test('the page names the present version of every file', async () => {
  const { page, next, files } = await stamp()
  assert.ok(files.length > 20)
  assert.ok(page === next, 'Run: node stamp.mjs')
})
