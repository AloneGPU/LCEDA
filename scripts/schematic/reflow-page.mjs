/** Reflow an existing EDA page by rigid translations of horizontal bands.
 * Source coordinates are y-down. Rules and title keepout use y-up.
 * A band boundary must not cut a wire. Source IDs and connectivity stay unchanged.
 */
import {verifyPinMotion} from './pin-incidence.mjs'
export function reflowPage(source, profile) {
  const raw = source.trimEnd().split(/\r?\n/)
  const rows = raw.map(line => {
    const sep = line.indexOf('||')
    if (sep < 0) throw Error('Invalid document record')
    const head = JSON.parse(line.slice(0,sep))
    return {head,body:JSON.parse(line.slice(sep+2).replace(/\|$/, '')),line,sep}
  })
  if(rows[0].body.docType!=='SCH_PAGE'||rows[0].body.uuid!==profile.id)throw Error('Unexpected page')
  const shift=(x,y)=>{
    const band=profile.bands.find(([xmin,xmax,ymin,ymax])=>x>=xmin&&x<xmax&&-y>=ymin&&-y<ymax)
    if(!band)throw Error('Unmapped point '+[x,y])
    return band[4]
  }
  const changes=new Map(),rects=[],labels=new Map()
  const update=(row,values)=>{
    for(const [k,v] of Object.entries(values)){
      if(!Number.isFinite(v)||!Number.isFinite(row.body[k]))throw Error('Invalid coordinate '+k)
      row.body[k]=v
    }
    changes.set(row.head.id,values)
  }
  const frame=rows.filter(r=>r.head.type==='COMPONENT'&&r.body.attrs?.DeviceName?.includes('Drawing-Symbol_A4'))
  if(frame.length!==1||frame[0].body.x!==0||frame[0].body.y!==0)throw Error('Require origin-aligned A4 frame')
  const dy=new Map()
  for(const r of rows){
    const b=r.body,k=r.head.type
    if(k==='COMPONENT'&&r!==frame[0]){
      const delta=shift(b.x,b.y)
      dy.set(r.head.id,delta)
      update(r,{y:b.y-delta})
    }else if(k==='LINE'){
      const delta=shift(b.startX,b.startY)
      if(delta!==shift(b.endX,b.endY))throw Error('Band cuts line '+r.head.id)
      if(dy.has(b.lineGroup)&&dy.get(b.lineGroup)!==delta)throw Error('Band cuts wire')
      dy.set(b.lineGroup,delta)
      const change={startY:b.startY-delta,endY:b.endY-delta}
      for(const [left,right,bottom,top,pinAxis,length] of profile.fanout||[]){
        if(b.startX<left||b.startX>right||-b.startY<bottom||-b.startY>top||b.startY!==b.endY)continue
        const anchor=Math.abs(b.startX-pinAxis)<Math.abs(b.endX-pinAxis)?'startX':'endX'
        const free=anchor==='startX'?'endX':'startX'
        const sign=Math.sign(b[free]-b[anchor])
        if(Math.abs(b[free]-b[anchor])>=length)continue
        change[free]=b[anchor]+sign*length
        labels.set(b.lineGroup,b[anchor]+sign*length/2)
      }
      update(r,change)
    }else if(k==='RECT'){
      const bounds=profile.boxes[[b.dotX1,b.dotX2,-b.dotY1,-b.dotY2].join(',')]
      if(!bounds)throw Error('Unknown module box')
      const [top,bottom]=bounds
      rects.push([b.dotX1,b.dotX2,bottom,top])
      update(r,{dotY1:-top,dotY2:-bottom})
    }else if(k==='TEXT'){
      const y=profile.text[[b.x,-b.y].join(',')]
      update(r,{y:-y})
    }else if(!['DOCHEAD','CANVAS','WIRE','COMPONENT','ATTR'].includes(k))throw Error('Unsupported '+k)
  }
  for(const r of rows){
    const b=r.body
    if(r.head.type!=='ATTR'||b.parentId===frame[0].head.id||b.y==null)continue
    const delta=dy.get(b.parentId)??(b.key==='NO_CONNECT'?shift(b.x,b.y):undefined)
    if(delta==null)throw Error('Unknown attribute owner '+b.key)
    const c={y:b.y-delta}
    if(labels.has(b.parentId)&&b.key==='NET')c.x=labels.get(b.parentId)
    update(r,c)
  }
  for(const [i,[l,r,b,t]] of rects.entries()){
    if(l<30||r>1130||b<profile.floor||t>785||b>=t)throw Error('Frame clearance')
    if(rects.slice(0,i).some(([x,y,z,w])=>r>x&&y>l&&t>z&&w>b))throw Error('Box overlap')
  }
  for(const row of rows){
    if(!changes.has(row.head.id))continue
    const b=row.body
    const points=row.head.type==='LINE'?[[b.startX,-b.startY],[b.endX,-b.endY]]:row.head.type==='RECT'?[]:[[b.x,-b.y]]
    if(points.some(([x,y])=>!rects.some(([l,r,z,w])=>x>=l&&x<=r&&y>=z&&y<=w)))throw Error('Outside module '+row.head.id+' '+JSON.stringify(points))
  }
  const result={changes:Object.fromEntries(changes),rects,source:rows.map(r=>changes.has(r.head.id)?r.line.slice(0,r.sep+2)+JSON.stringify(r.body)+(r.line.endsWith('|')?'|':''):r.line).join('\n')}
  verifyPinMotion(source,result.source,profile.anchors)
  return result
}
