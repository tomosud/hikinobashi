import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const files = new Set(['index.html','LICENSE.txt','style.css','surface.js','viewer.js','app.js','bath.js','controls.js','engine.js','enlarge.js','film.js','gels.js','geometry.js','grain.js','gpu.js','logo.js','motion.js','negative.js','optics.js','plants.js','png.js','prints.js','radiance.js','sample.js','scale.js','scene.js','spectra.js','stash.js','stocks.js','timeline.js','tone.js','zip.js'])
const data = /^(profiles|models|photos)\/[\w-]+\.(json|txt|bin|webp)$/
const types = {txt:'text/plain',bin:'application/octet-stream',webp:'image/webp',json:'application/json',html:'text/html',js:'text/javascript',css:'text/css'}
const port=Number(process.env.PORT)||4174
createServer(async(req,res)=>{
  const path = req.url.split('?')[0].slice(1) || 'index.html'
  if(!files.has(path) && !data.test(path)){
    res.writeHead(path==='favicon.ico'?204:404).end()
    return
  }
  try{
    const kind=path.split('.').pop()
    const body=await readFile(new URL(path,import.meta.url))
    res.writeHead(200,{'Content-Type':types[kind]+(/bin|webp/.test(kind)?'':'; charset=utf-8'),'Cache-Control':'no-cache'}).end(body)
  } catch { res.writeHead(500).end() }
}).listen(port,'127.0.0.1',()=>console.log(`http://127.0.0.1:${port}/`))

