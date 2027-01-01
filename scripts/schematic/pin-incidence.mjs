// Relative offsets measured in document coordinates (source Y down).
// Rigid translations only. This does not prove net label or wire junction integrity.
export function pinIncidence(source, anchors) {
  if(!anchors?.length) throw Error('Missing live pin offsets')
  const components=new Map(), lines=[], owners=new Set()
  for(const line of source.trimEnd().split(/\r?\n/)){
    const i=line.indexOf('||'), {type,id}=JSON.parse(line.slice(0,i))
    const b=JSON.parse(line.slice(i+2).replace(/\|$/,''))
    if(type==='COMPONENT')components.set(id,b)
    if(type==='ATTR' && b.key==='Designator' && b.value)owners.add(b.parentId)
    if(type==='LINE')lines.push([id,b])
  }
  const hits=[]
  for(const [id,num,dx,dy] of anchors){
    const c=components.get(id)
    if(!c || num==null || ![c.x,c.y,dx,dy].every(Number.isFinite))throw Error('Invalid pin '+id)
    owners.delete(id)
    const x=c.x+dx,y=c.y+dy
    const wires=lines.filter(([,b])=>{
      const {startX:a,startY:f,endX:g,endY:h}=b
      return (x-a)*(x-g)<=0 && (y-f)*(y-h)<=0 && (x-a)*(h-f)===(y-f)*(g-a)
    }).map(([wid])=>wid).sort()
    hits.push(JSON.stringify([id,num,c.partId,c.rotation,c.isMirror,wires]))
  }
  if(owners.size)throw Error('Missing component pins '+[...owners])
  return hits.sort()
}
export function verifyPinMotion(before,after,anchors){
  const a=pinIncidence(before,anchors),b=pinIncidence(after,anchors)
  const i=a.findIndex((v,k)=>b[k]!==v)
  if(i!==-1)throw Error('Pin contact changed '+a[i]+' -> '+b[i])
  return a.filter(s=>JSON.parse(s).at(-1).length).length
}
