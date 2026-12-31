import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const files = new Set(['index.html','style.css','app.js','controls.js','engine.js','film.js','geometry.js','gpu.js','motion.js','negative.js','optics.js','prints.js','radiance.js','sample.js','scene.js','spectra.js','timeline.js',
  'profiles/SPEKTRAFILM_LICENSE.txt','profiles/CHANGELOG.txt',
  'profiles/kodak_portra_400.json','profiles/kodak_ektar_100.json','profiles/fujifilm_pro_400h.json',
  'profiles/kodak_portra_endura.json','profiles/fujifilm_crystal_archive_typeii.json'])
const types = {txt:'text/plain',json:'application/json',html:'text/html',js:'text/javascript',css:'text/css'}
const port=Number(process.env.PORT)||4174
createServer(async(req,res)=>{
  const path = req.url.split('?')[0].slice(1) || 'index.html'
  if(!files.has(path)){
    res.writeHead(path==='favicon.ico'?204:404).end()
    return
  }
  try{
    const body=await readFile(new URL(path,import.meta.url))
    res.writeHead(200,{'Content-Type':types[path.split('.').pop()]+'; charset=utf-8','Cache-Control':'no-cache'}).end(body)
  } catch { res.writeHead(500).end() }
}).listen(port,'127.0.0.1',()=>console.log(`http://127.0.0.1:${port}/`))

