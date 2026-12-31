// Radiance RGBE, Y-major scanlines. Decode before resampling, retaining
// linear values above display white. Bound working storage to one scanline.
export function decodeHDR(buffer){
  const data=new Uint8Array(buffer)
  let pos=0
  const invalid=()=>{throw Error('Invalid or unsupported Radiance RGBE image.')}
  function line(){
    const end=data.indexOf(10,pos)
    if(end<0||end>32768)invalid()
    const text=new TextDecoder().decode(data.subarray(pos,end)).trim()
    pos=end+1
    return text
  }
  if(!/^#\?(RADIANCE|RGBE)$/.test(line()))invalid()
  let header
  while((header=line()))if(header.startsWith('FORMAT=')&&header!=='FORMAT=32-bit_rle_rgbe')invalid()
  const dims=/^([+-])Y\s+(\d+)\s+([+-])X\s+(\d+)$/.exec(line())
  if(!dims)invalid()
  const w=+dims[4],h=+dims[2]
  if(!w||!h||w*h>128e6||Math.max(w,h)>65536)invalid()
  const zoom=Math.min(1,4096/Math.max(w,h))
  const width=Math.max(1,Math.round(w*zoom)),height=Math.max(1,Math.round(h*zoom))
  const linear=new Float32Array(width*height*4), row=new Uint8Array(w*4)
  for(let j=0;j<h;j++){
    if(w>=8&&w<=32767&&data[pos]===2&&data[pos+1]===2&&data[pos+2]<128){
      if(data[pos+2]*256+data[pos+3]!==w)invalid()
      pos+=4
      for(let c=0;c<4;c++){
        let i=0
        while(i<w){
          const code=data[pos++],run=code>128,n=run?code-128:code
          if(!n||i+n>w||pos+(run?1:n)>data.length)invalid()
          if(run){
            const sample=data[pos++]
            for(let k=0;k<n;k++)row[4*(i++)+c]=sample
          }else for(let k=0;k<n;k++)row[4*(i++)+c]=data[pos++]
        }
      }
    }else{
      if(pos+w*4>data.length)invalid()
      row.set(data.subarray(pos,pos+w*4));pos+=w*4
    }
    const y=Math.floor((dims[1]==='-'?j:h-1-j)*height/h)
    for(let i=0;i<w;i++){
      const x=Math.floor((dims[3]==='+'?i:w-1-i)*width/w)
      const at=4*(y*width+x),e=row[i*4+3]
      const gain=e?2**(e-136):0
      for(let c=0;c<3;c++)linear[at+c]+=Math.min(65000,row[i*4+c]*gain)
      linear[at+3]++
    }
  }
  for(let i=0;i<linear.length;i+=4){
    for(let c=0;c<3;c++)linear[i+c]/=linear[i+3]
    linear[i+3]=1
  }
  return {linear,width,height}
}

