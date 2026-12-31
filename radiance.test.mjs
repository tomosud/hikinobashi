import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeHDR} from './radiance.js'
function hdr(w,pixels){
  const header=new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X '+w+'\n')
  return Uint8Array.from([...header,...pixels]).buffer
}
test('RGBE preserves highlights beyond display white',()=>{
  const {linear}=decodeHDR(hdr(1,[128,64,32,132]))
  assert.deepEqual([...linear],[8,4,2,1])
})
test('RGBE reads scanline runs, rejects incomplete channels',()=>{
  const row=[2,2,0,8,136,128,136,64,136,32,136,132]
  const {linear}=decodeHDR(hdr(8,row))
  assert.deepEqual([...linear.slice(-4)],[8,4,2,1])
  assert.throws(()=>decodeHDR(hdr(8,row.slice(0,-1))))
})
