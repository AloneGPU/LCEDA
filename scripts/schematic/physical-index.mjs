/** Only archived identities and pin records may reconcile two views. */
export function indexBoard(records){
  const attrs=new Map(),nets=new Map(),byRef=new Map(),byUid=new Map()
  function add(map,key,value){
    if(!map.has(key))map.set(key,[])
    map.get(key).push(value)
  }
  for(const r of records){
    if(r[0]==='ATTR'&&r[3]){
      if(!attrs.has(r[3]))attrs.set(r[3],Object.create(null))
      attrs.get(r[3])[r[7]]=r[8]
    }
    if(r[0]==='PAD_NET')add(nets,r[1],[String(r[2]),r[3]||''])
  }
  for(const r of records)if(r[0]==='COMPONENT'){
    const a=attrs.get(r[1]),uid=r[7]?.['Unique ID']
    if(!a?.Designator)continue
    const obj={id:r[1],layer:r[3],x:r[4],y:r[5],rot:r[6],uid,ref:a.Designator,
      footprint:a.Footprint,device:a.Device,channel:r[7]?.['Channel ID'],pads:nets.get(r[1])||[]}
    add(byRef,obj.ref,obj)
    if(uid)add(byUid,uid,obj)
  }
  return {byRef,byUid}
}

// A rotated pair is evidence of a repeated circuit only, never of two
// independent training samples. Keep both physical instances for review.
export function repeatedBoard(index){
  const pairs=[]
  let center
  if(index.byRef.size<2)return null
  for(const [ref,parts] of index.byRef){
    if(parts.length!==2)return null
    const [a,b]=parts
    if(!a.uid||a.uid!==b.uid||index.byUid.get(a.uid)?.length!==2||
      !a.device||a.device!==b.device||a.layer!==b.layer||
      a.channel!==b.channel||Math.abs(a.rot-b.rot)%360!==180||
      ![a.x,b.x,a.y,b.y].every(Number.isFinite)||Math.hypot(a.x-b.x,a.y-b.y)<0.001)return null
    const point=[(a.x+b.x)/2,(a.y+b.y)/2]
    center??=point
    if(Math.hypot(point[0]-center[0],point[1]-center[1])>0.001)return null
    const key=o=>JSON.stringify(o.pads.map(p=>JSON.stringify(p)).sort())
    if(key(a)!==key(b))return null
    pairs.push({ref,uid:a.uid,ids:[a.id,b.id],footprints:[a.footprint,b.footprint],padCount:a.pads.length})
  }
  return {center,pairs,trainingApproved:false}
}

export function singleBoardPads(records,pages){
  const {byRef,byUid}=indexBoard(records)
  const aliases=new Map(),pads=new Map()
  const cs=pages.flatMap(p=>p.components)
  for(const c of cs){
    if(!c.uid||byRef.has(c.designator)||byUid.get(c.uid)?.length!==1||
       cs.filter(x=>x.uid===c.uid).length!==1)continue
    const [o]=byUid.get(c.uid)
    if(byRef.get(o.ref)?.length!==1||cs.some(x=>x.designator===o.ref)||
      !c.footprintId||c.footprintId!==o.footprint||!o.device||o.device!==c.device)continue
    const pins=new Set(o.pads.map(([n])=>n))
    if(pins.size!==c.pins.length||!c.pins.every(p=>pins.has(p.number)))continue
    aliases.set(o.ref,c.designator)
    c.physicalRef=o.ref
  }
  for(const [ref,parts] of byRef){
    if(parts.length!==1)throw Error('Ambiguous single-board reference '+ref)
    for(const [num,net] of parts[0].pads){
      const id=(aliases.get(ref)??ref)+'.'+num
      if(!pads.has(id))pads.set(id,new Set())
      if(net)pads.get(id).add(net)
    }
  }
  return pads
}
/** Inspect the package actually embedded in an EPRO board. Never infer a
 * replacement net from pad position or from the shared footprint title. */
export async function inspectPhysical(records,zip,pages,meta,rows){
  const index=indexBoard(records)
  const local=new Map()
  let current
  for(const r of records){
    if(r[0]==='DOCTYPE')current=undefined
    if(r[0]==='HEAD'){
      current=r[1]?.uuid?{source:r[1].source,pads:[]}:undefined
      if(current)local.set(r[1].uuid,current)
    }
    if(r[0]==='PAD'&&current)current.pads.push(r)
  }
  const cache=new Map()
  async function geometry(id){
    if(!id)return []
    if(local.has(id))return local.get(id).pads
    if(!cache.has(id)){
      const f=zip.file('FOOTPRINT/'+id+'.efoo')
      cache.set(id,f?rows(await f.async('string')).filter(t=>t[0]==='PAD'):[])
    }
    return cache.get(id)
  }
  for(const page of pages)for(const c of page.components){
    const uid=c.instance?.uid||c.uid
    const matches=uid&&index.byUid.get(uid)
    const direct=index.byRef.get(c.designator)
    const f=matches?.length===1?matches[0]:direct?.length===1?direct[0]:null
    if(!f||c.repeatedIds||c.unverifiedInstance)continue
    const part=meta.devices?.[f.device]?.attributes||{}
    const supplier=records.find(r=>r[0]==='ATTR'&&r[3]===f.id&&r[7]==='Supplier Part')?.[8]||part['Supplier Part']
    const issues=[]
    if(f.uid&&uid&&f.uid!==uid)issues.push('uid')
    if(f.device&&c.device&&f.device!==c.device)issues.push('device')
    if(supplier&&c.lcscPart&&supplier!==c.lcscPart)issues.push('supplier')
    if(f.footprint!==c.footprintId)issues.push('footprint')
    if(!issues.length&&!c.pins.length&&f.uid&&f.uid===uid&&f.ref===c.designator){
      const pads=await geometry(f.footprint)
      const netRows=records.filter(r=>r[0]==='PAD_NET'&&r[1]===f.id)
      if(pads.length&&pads.length===netRows.length&&pads.every(p=>p[9]?.length&&
        netRows.some(r=>r[4]===p[1]&&r[2]===p[5]&&r[3]==='')))
        c.holeEvidence={id:f.id,pads:pads.length,largestDrill:Math.max(...pads.map(p=>p[9][1]))}
    }
    if(!issues.length)continue
    const sch=await geometry(c.footprintId),actual=await geometry(f.footprint)
    const padChanges=[]
    for(const t of sch){
      const numbered=actual.filter(q=>q[5]===t[5])
      const samePos=actual.filter(q=>q[4]===t[4]&&q[6]===t[6]&&q[7]===t[7])
      if(numbered.some(q=>samePos.includes(q)&&JSON.stringify(q.slice(8,11))===JSON.stringify(t.slice(8,11))))continue
      const q=samePos.length===1?samePos[0]:numbered.length===1?numbered[0]:undefined
      padChanges.push({number:t[5],xy:t.slice(6,8),boardNumber:q?.[5],boardXY:q?.slice(6,8),
        boardNets:q?f.pads.filter(([n])=>n===String(q[5])).map(([,net])=>net):[],
        sameShape:!!q&&JSON.stringify(t.slice(8,11))===JSON.stringify(q.slice(8,11))})
    }
    c.boardDifference={issues,physicalId:f.id,ref:f.ref,device:f.device,supplier,mpn:part['Manufacturer Part'],
      footprint:f.footprint,source:local.get(f.footprint)?.source,libraryCount:sch.length,boardCount:actual.length,padChanges}
  }
}
