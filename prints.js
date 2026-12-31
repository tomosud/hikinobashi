import { ask } from './controls.js'
import { zip } from './zip.js'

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

let rows=[], picked=[], working=false, revision=0, zoom=1, x=0,y=0
const previewURLs=[], fullURLs=[]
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
    const controls=element('div',null,'row')
    controls.append(button('PNG',async()=>download(await query('files','get',m.id),'Hikinobashi-'+m.created)),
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
  const image=await createImageBitmap(blob)
  const size=360/Math.max(image.width,image.height)
  const canvas=document.createElement('canvas')
  canvas.width=Math.max(1,Math.round(image.width*size))
  canvas.height=Math.max(1,Math.round(image.height*size))
  const ctx=canvas.getContext('2d')
  ctx.imageSmoothingQuality='high'
  ctx.drawImage(image,0,0,canvas.width,canvas.height)
  image.close()
  const thumb=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.9))
  if(!thumb)throw Error('Thumbnail encoding failed')
  const m={...meta,thumb,id:crypto.randomUUID(),created:Date.now()}
  await write(m,blob)
  rows.unshift({...m,url:url(thumb,previewURLs)})
  render()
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
      read:async()=>await query('files','get',m.id)??Promise.reject(Error('A print has no stored file')),
    }))
    const step=i=>{$('downloadPrints').textContent='Packing '+(i+1)+' of '+files.length}
    let part=0
    for await(const {blob} of zip(files,{step}))download(blob,'Hikinobashi prints '+stamp(Date.now())+(++part>1?' part '+part:''))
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

function transform(){
  for(const img of compare.querySelectorAll('img'))
    img.style.transform='translate('+x*100+'%,'+y*100+'%) scale('+zoom+')'
}
function fit(){
  x=y=0;zoom=1;transform()
}
function show(full=false){
  if(!viewer.open)viewer.showModal()
  const version=++revision
  compare.replaceChildren();release(fullURLs);fit()
  $('collection').hidden=full
  compare.hidden=!full
  $('compareBtn').hidden=full
  $('downloadPrints').hidden=$('deletePrints').hidden=full
  $('allPrints').hidden=$('fitPrints').hidden=!full
  selection()
  if(!full)return
  compare.dataset.count=picked.length
  for(const id of picked){
    const m=rows.find(row=>row.id===id)
    const frame=element('figure')
    const window=element('div',null,'window')
    const img=thumbnail(m)
    window.append(img)
    const caption=element('figcaption',description(m)+(m.color?(m.film?' · '+m.film+' / '+m.paper:'')+(m.pack?' · M '+m.pack[1].toFixed(0)+' Y '+m.pack[2].toFixed(0):''):' · Grade '+m.grade)+' · f/'+m.aperture)
    caption.title=m.name+' · '+m.width+' × '+m.height
    frame.append(window,caption)
    compare.append(frame)
    query('files','get',id).then(blob=>{
      if(version===revision&&blob)img.src=url(blob,fullURLs)
    })
  }
}
$('library').onclick=()=>{picked=[];show()}
$('back').onclick=()=>viewer.close()
$('compareBtn').onclick=()=>show(true)
$('allPrints').onclick=()=>show()
$('fitPrints').onclick=fit
viewer.onclose=()=>{revision++;release(fullURLs);compare.replaceChildren()}
compare.onwheel=e=>{
  const target=e.target.closest('.window')
  if(!target)return
  e.preventDefault()
  const r=target.getBoundingClientRect()
  const next=Math.max(1,Math.min(40,zoom*Math.exp(-e.deltaY*.0018)))
  x+=(e.clientX/r.width-r.left/r.width-.5-x)*(1-next/zoom)
  y+=((e.clientY-r.top)/r.height-.5-y)*(1-next/zoom)
  zoom=next
  if(zoom===1)fit()
  else transform()
}
let drag
compare.onpointerdown=e=>{
  const pane=e.target.closest('.window')
  if(!pane)return
  e.preventDefault()
  compare.setPointerCapture(e.pointerId)
  drag={x,y,px:e.clientX,py:e.clientY,w:pane.clientWidth,h:pane.clientHeight}
}
compare.onpointermove=e=>{
  if(!drag)return
  x=drag.x+(e.clientX-drag.px)/drag.w
  y=drag.y+(e.clientY-drag.py)/drag.h
  transform()
}
compare.onlostpointercapture=()=>{drag=null}
compare.ondblclick=fit

