import { ask } from './controls.js'
import { zip } from './zip.js'
import { settle } from './motion.js'
import { createViewer } from './viewer.js'
import { scaleBar } from './scale.js'

// Keep full-resolution blobs out of gallery queries. The two stores are
// always changed together, including on a quota failure.
const $ = id => document.getElementById(id)
const db = new Promise((resolve,reject)=>{
  const request=indexedDB.open('Hikinobashi',1)
  request.onupgradeneeded=()=>{
    request.result.createObjectStore('prints',{keyPath:'id'})
    request.result.createObjectStore('files')
  }
  request.onsuccess=()=>resolve(request.result)
  request.onerror=()=>reject(request.error)
})
async function query(store,method,...args){
  const database=await db
  return new Promise((resolve,reject)=>{
    const req=database.transaction(store).objectStore(store)[method](...args)
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
}
// Work on a file away from the page, which stays quick meanwhile.
async function aside(job){
  const worker=new Worker(import.meta.resolve('./png.js'),{type:'module'})
  try{return await new Promise((resolve,reject)=>{
    worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data)
    worker.onerror=e=>reject(Error(e.message||'The file could not be read'))
    worker.postMessage(job)
  })}finally{worker.terminate()}
}
// The way a print hangs is kept beside the file, which stays as it was made.
// Only a file which leaves is turned.
export async function oriented(blob,turn){
  if(!turn)return blob
  if(new DataView(await blob.slice(24,25).arrayBuffer()).getUint8(0)===16)return (await aside({blob,turn})).blob
  return new Promise(async resolve=>(await drawn(blob,turn)).toBlob(resolve,'image/png'))
}
// The picture on a canvas, turned clockwise by quarters. most: its long side.
async function drawn(blob,turn=0,most=Infinity){
  const image=await createImageBitmap(blob), {width,height}=image, k=Math.min(1,most/Math.max(width,height))
  const w=Math.max(1,Math.round(width*k)), h=Math.max(1,Math.round(height*k)), canvas=element('canvas')
  canvas.width=turn%2?h:w;canvas.height=turn%2?w:h
  const ctx=canvas.getContext('2d')
  ctx.imageSmoothingQuality='high'
  ctx.translate(canvas.width/2,canvas.height/2);ctx.rotate(turn*Math.PI/2)
  ctx.drawImage(image,-w/2,-h/2,w,h);image.close()
  return canvas
}
async function thumbOf(blob,turn){
  const canvas=await drawn(blob,turn,360), thumb=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.9))
  if(!thumb)throw Error('Thumbnail encoding failed')
  return thumb
}
// Hang a print another way round. One after the other, so the last one counts.
let turning=Promise.resolve()
export function turnPrint(id,turn){
  const row=rows.find(m=>m.id===id)
  if(row)row.turn=turn
  return turning=turning.then(async()=>{
    const row=rows.find(m=>m.id===id)
    if(!row||row.turn!==turn)return
    const thumb=await thumbOf(await query('files','get',id),turn), {url:old,...meta}=row, database=await db
    await new Promise((resolve,reject)=>{
      const tx=database.transaction('prints','readwrite')
      tx.objectStore('prints').put({...meta,turn,thumb});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)
    })
    URL.revokeObjectURL(old);Object.assign(row,{thumb,url:url(thumb,previewURLs)});render()
  }).catch(error=>console.error(error))
}
// With a blob, store one new print. Without, remove a list of them.
async function write(meta,blob){
  const database=await db
  return new Promise((resolve,reject)=>{
    const tx=database.transaction(['prints','files'],'readwrite')
    const files=tx.objectStore('files'), prints=tx.objectStore('prints')
    tx.oncomplete=resolve
    tx.onabort=()=>reject(tx.error)
    if(blob){
      prints.add(meta)
      files.add(blob,meta.id)
    }else for(const m of meta){
      prints.delete(m.id)
      files.delete(m.id)
    }
  })
}
export function download(blob,label){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(blob)
  a.download=label+(blob.type==='application/zip'?'.zip':'.png')
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),120000)
}

let rows=[], picked=[], working=false, revision=0
const previewURLs=[]
const viewer=$('viewer'), grid=$('grid'), compare=$('compare')
function release(list){for(const url of list)URL.revokeObjectURL(url);list.length=0}
function url(blob,list){const path=URL.createObjectURL(blob);list.push(path);return path}
function element(type,text,className){
  const el=document.createElement(type)
  if(text!=null)el.textContent=text
  if(className)el.className=className
  return el
}
const description=m=>(m.test?'Strip':'Print')+' · '+Number(m.seconds.toFixed(2))+' s · '+(m.color?'Color':'B&W')
function thumbnail(m){
  const img=element('img')
  img.src=m.url
  img.alt=m.name+' · '+description(m)
  img.loading='lazy'
  return img
}
function button(title,callback){
  const b=element('button',title)
  b.onclick=callback
  return b
}
function selection(){
  const n=picked.length
  $('compareBtn').disabled=!n||n>4
  $('compareBtn').textContent=n?'Compare '+n:'Compare'
  $('compareBtn').title=n>4?'Up to four prints at a time':''
  $('downloadPrints').disabled=$('deletePrints').disabled=working||!rows.length
  if(!working)$('downloadPrints').textContent='Download '+(n||'all')
  $('deletePrints').textContent='Delete '+(n||'all')
  for(const input of grid.querySelectorAll('input')){
    input.checked=picked.includes(input.value)
  }
}
function render(){
  $('viewerCount').textContent=rows.length
  $('tray').hidden=!rows.length
  $('tray').replaceChildren()
  grid.replaceChildren()
  $('empty').hidden=!!rows.length
  for(const m of rows){
    const open=()=>{picked=[m.id];show(true)}
    if($('tray').children.length<6){
      const b=button('',open)
      b.append(thumbnail(m))
      b.title=description(m)
      $('tray').append(b)
    }
    const card=element('article')
    const image=button('',open)
    image.append(thumbnail(m))
    const label=element('label',null,'meta')
    const check=element('input')
    check.type='checkbox';check.value=m.id
    check.onchange=()=>{
      picked=check.checked?[...picked,m.id]:picked.filter(id=>id!==m.id)
      selection()
    }
    label.append(check,document.createTextNode(description(m)))
    const info=element('div',m.color&&m.film?m.film+' / '+m.paper:m.name,'printName')
    info.title=m.name
    const controls=element('div',null,'row'),save=button('PNG',async()=>{
      save.disabled=true
      try{download(await oriented(await query('files','get',m.id),m.turn),'Hikinobashi-'+m.created)}
      catch(error){console.error(error);alert('This print could not be written.')}
      finally{save.disabled=false}
    })
    save.title='Download this print. New prints are 16-bit PNG'
    controls.append(save,
      button('Delete',()=>remove([m])))
    card.append(image,label,info,element('small',new Date(m.created).toLocaleString()),controls)
    grid.append(card)
  }
  selection()
}
async function read(){
  const stored=await query('prints','getAll')
  release(previewURLs)
  rows=stored.sort((a,b)=>b.created-a.created).map(m=>({...m,url:url(m.thumb,previewURLs)}))
  render()
}
const ready=read().catch(()=>{$('saved').textContent='Storage unavailable'})
export async function archive(blob,meta){
  await ready
  const thumb=await thumbOf(blob,meta.turn)
  const m={...meta,thumb,id:crypto.randomUUID(),created:Date.now()}
  await write(m,blob)
  rows.unshift({...m,url:url(thumb,previewURLs)})
  render()
  return m
}

// ---- Many prints at once ---------------------------------------------------
const chosen=()=>picked.length?rows.filter(m=>picked.includes(m.id)):[...rows]
const two=v=>String(v).padStart(2,'0')
function stamp(t){
  const d=new Date(t)
  return d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate())+' '+two(d.getHours())+two(d.getMinutes())+two(d.getSeconds())
}
async function save(list){
  if(working||!list.length)return false
  working=true;selection()
  try{
    const old=[...list].sort((a,b)=>a.created-b.created), digits=String(old.length).length
    const files=old.map((m,i)=>({
      name:'Hikinobashi '+stamp(m.created)+' '+String(i+1).padStart(digits,'0')+'.png',
      date:new Date(m.created),
      read:async()=>oriented(await query('files','get',m.id)??await Promise.reject(Error('A print has no stored file')),m.turn),
    }))
    const step=i=>{$('downloadPrints').textContent='Packing '+(i+1)+' of '+files.length}
    let part=0
    for await(const {blob} of zip(files,{step,ahead:Math.max(2,Math.min(5,navigator.hardwareConcurrency>>1,(navigator.deviceMemory??8)>>1)),sum:async blob=>(await aside({sum:blob})).crc}))download(blob,'Hikinobashi prints '+stamp(Date.now())+(++part>1?' part '+part:''))
    return true
  }catch(error){
    console.error(error)
    alert('Could not pack these prints. Nothing was deleted. Try fewer at a time.')
    return false
  }finally{working=false;selection()}
}

// Deleting asks first, and wants a typed word before the whole collection
// goes. Even then the files stay in storage while Undo is offered. Leaving the
// page in that time keeps the prints.
let leaving=null
async function commit(){
  if(!leaving)return
  const {list,timer}=leaving
  clearTimeout(timer);leaving=null;$('undo').hidden=true
  try{await write(list);for(const m of list)URL.revokeObjectURL(m.url)}
  catch(error){console.error(error);restore(list);alert('Could not delete these prints. They are still here.')}
}
function restore(list){
  rows=[...rows,...list].sort((a,b)=>b.created-a.created)
  render()
}
async function remove(list){
  if(working||!list.length)return
  const every=list.length===rows.length&&rows.length>1, dialog=$('remove'), word=dialog.querySelector('input'), go=dialog.querySelector('.danger')
  const count=list.length===1?'this print':every?'all '+list.length+' prints':list.length+' prints'
  dialog.querySelector('h2').textContent='Delete '+count+'?'
  dialog.querySelector('p').textContent=(list.length===1?'It exists':'They exist')+' only in this browser. Undo is offered for 20 seconds, then '+(list.length===1?'it is':'they are')+' gone for good.'
  $('removeWord').hidden=!every
  word.value='';go.disabled=every;go.textContent='Delete '+(list.length===1?'print':list.length+' prints')
  word.oninput=()=>{go.disabled=word.value.trim()!=='DELETE'}
  const answer=await ask(dialog)
  if(answer==='save'){
    // Come back to the question; a started download is not yet a saved file.
    if(await save(list))remove(list)
    return
  }
  if(answer!=='delete'||(every&&word.value.trim()!=='DELETE'))return
  await commit()
  rows=rows.filter(m=>!list.includes(m))
  picked=picked.filter(id=>!list.some(m=>m.id===id))
  leaving={list,timer:setTimeout(commit,20000)}
  $('undo').hidden=false
  $('undo').firstElementChild.textContent=list.length===1?'Print deleted':list.length+' prints deleted'
  render()
}
$('undo').querySelector('button').onclick=()=>{
  if(!leaving)return
  clearTimeout(leaving.timer)
  const {list}=leaving
  leaving=null;$('undo').hidden=true
  restore(list)
}
$('downloadPrints').onclick=()=>save(chosen())
$('deletePrints').onclick=()=>remove(chosen())

// ---- The print in the hand -------------------------------------------------
// Every pane shows its sheet from the same point of view: tilted against the
// light, and magnified at the same place.
let maker=null, panes=[], moving=0, last=0
export const connect=device=>{maker=createViewer(device)}
const front={x:0,y:0,lean:0,turn:0,zoom:0} // zoom counts in powers of e
const view={...front}, speed={...front}, goal={...front}
const most=Math.log(40000)
const point=v=>({...v,zoom:Math.exp(v.zoom)})
function animate(now){
  const dt=Math.min(.05,Math.max(.001,(now-last)/1000));last=now
  let still=true
  for(const key in view){
    const old=view[key];
    [view[key],speed[key]]=settle(old,speed[key],goal[key],key==='lean'||key==='turn'?11:17,dt)
    const near=(key==='x'||key==='y'?1e-4/Math.exp(goal.zoom):1e-4)
    if(Math.abs(view[key]-goal[key])>near||Math.abs(speed[key])>near*20)still=false
  }
  for(const p of panes){
    const end=p.goal
    if(p.angle!==end){[p.angle,p.rate]=settle(p.angle,p.rate,end,9,dt);if(Math.abs(p.angle-end)<1e-4&&Math.abs(p.rate)<1e-3)p.angle=end;else still=false}
  }
  if(still)Object.assign(view,goal)
  for(const p of panes){p.draw(point(view));scaleBar(p.scale,view.zoom>1.2?p.micron(point(view)):0)}
  moving=still?0:requestAnimationFrame(animate)
}
function redraw(){if(!moving&&panes.length){last=performance.now()-16;moving=requestAnimationFrame(animate)}}
function fit(){Object.assign(goal,front);redraw()}
function empty(){revision++;panes.forEach(p=>p.close());panes=[];compare.replaceChildren()}
new ResizeObserver(redraw).observe(compare)
function show(full=false){
  if(!viewer.open)viewer.showModal()
  empty();Object.assign(goal,front);Object.assign(view,front)
  const version=revision
  $('collection').hidden=full
  compare.hidden=!full
  $('compareBtn').hidden=full
  $('downloadPrints').hidden=$('deletePrints').hidden=full
  $('allPrints').hidden=$('fitPrints').hidden=$('handling').hidden=!full
  selection()
  if(!full)return
  compare.dataset.count=picked.length
  for(const id of picked){
    const m=rows.find(row=>row.id===id)
    const frame=element('figure')
    const window=element('div',null,'window')
    const canvas=element('canvas')
    canvas.setAttribute('role','img');canvas.setAttribute('aria-label',m.name+' · '+description(m))
    const scale=element('span',null,'scale');scale.hidden=true
    window.append(canvas,scale)
    const caption=element('figcaption',description(m)+(m.color?(m.film?' · '+m.film+' / '+m.paper:'')+(m.pack?' · M '+m.pack[1].toFixed(0)+' Y '+m.pack[2].toFixed(0):''):' · Grade '+m.grade)+' · f/'+m.aperture)
    caption.title=m.name+' · '+(m.turn%2?m.height+' × '+m.width:m.width+' × '+m.height)
    frame.append(window,caption)
    compare.append(frame)
    const pane=maker.pane(canvas,m)
    pane.scale=scale;pane.rate=0;pane.angle=pane.goal=(m.turn??0)*Math.PI/2
    const way=button('Turn',()=>{pane.goal+=Math.PI/2;goal.x=goal.y=0;turnPrint(id,((m.turn??0)+1)%4);redraw()})
    way.title='Turn this print by a quarter, clockwise. Its file is saved the same way round';frame.append(way)
    panes.push(pane)
    query('files','get',id).then(async blob=>{
      if(version!==revision||!blob)return
      await pane.show(blob)
      if(version===revision)redraw()
    }).catch(error=>{console.error(error);caption.textContent='This print could not be read'})
  }
}
$('library').onclick=()=>{picked=[];show()}
$('back').onclick=()=>viewer.close()
$('compareBtn').onclick=()=>show(true)
$('allPrints').onclick=()=>show()
$('fitPrints').onclick=fit
viewer.onclose=empty
const paneAt=e=>panes.find(p=>p.canvas.parentNode===e.target.closest('.window'))
const place=(e,r)=>[e.clientX-r.left,e.clientY-r.top]
const within=(v,edge)=>Math.max(-edge,Math.min(edge,v))
function look(x,y,[w,h]){goal.x=within(x,w/2);goal.y=within(y,h/2)}
compare.onwheel=e=>{
  const pane=paneAt(e)
  if(!pane)return
  e.preventDefault()
  const r=pane.canvas.getBoundingClientRect(), n=(e.deltaMode?e.deltaY*33:e.deltaY)*.0022
  const zoom=Math.max(0,Math.min(most,goal.zoom-n*(goal.zoom>2?1.4:1))), k=1-Math.exp(goal.zoom-zoom)
  // The spot under the pointer stays there.
  const [x,y]=pane.spot(point(goal),...place(e,r))
  look(goal.x+(x-goal.x)*k,goal.y+(y-goal.y)*k,pane.room())
  goal.zoom=zoom
  if(!zoom)goal.x=goal.y=0
  redraw()
}
let drag
compare.onpointerdown=e=>{
  const pane=paneAt(e)
  if(!pane)return
  e.preventDefault()
  compare.setPointerCapture(e.pointerId)
  // A whole sheet is tilted. Under the magnifier it is moved about instead.
  drag={pane,px:e.clientX,py:e.clientY,tilt:e.button===2||e.shiftKey||goal.zoom<.05}
}
compare.onpointermove=e=>{
  if(!drag)return
  const dx=e.clientX-drag.px, dy=e.clientY-drag.py, r=drag.pane.canvas.getBoundingClientRect()
  if(drag.tilt){
    const turn=goal.turn-dx/r.height*2.1, lean=goal.lean-dy/r.height*2.1, k=Math.min(1,1.2/Math.hypot(turn,lean))
    goal.turn=turn*k;goal.lean=lean*k
  }else{
    const a=drag.pane.spot(point(goal),drag.px-r.left,drag.py-r.top), b=drag.pane.spot(point(goal),...place(e,r))
    look(goal.x+a[0]-b[0],goal.y+a[1]-b[1],drag.pane.room())
  }
  drag.px=e.clientX;drag.py=e.clientY
  redraw()
}
compare.onlostpointercapture=()=>{
  drag=null
  // Almost straight counts as straight, where the colours are exact.
  if(Math.hypot(goal.lean,goal.turn)<.07){goal.lean=goal.turn=0;redraw()}
}
compare.oncontextmenu=e=>e.preventDefault()
compare.ondblclick=fit
