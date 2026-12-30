import {unwiredPin} from '../../src/lib/schematicElectrical.ts'
import {singleBoardPads,inspectPhysical} from './physical-index.mjs'
import {resolveScopes,compareHierarchy,verifyBusPorts} from './resolve-scopes.mjs'
/** Read-only EPRO page import. Net names come only from archived schematic primitives. */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'

const src='.cache/takeover-clean-final/'
const read=p=>fs.readFileSync(p,'utf8')
const rows=s=>s.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const out=process.argv[2]
if(!out || !/^[a-z0-9-]+$/.test(out))throw Error('Provide a new local run ID')
const dir='.cache/'+out
fs.mkdirSync(dir)
const config=JSON.parse(read('.cache/pcb-ml/local-sources.json'))
const selected=new Set(rows(read(src+'tasks.jsonl')).filter(t=>!isExcludedPcbSource(t)).map(t=>t.boardId))
const manifest=rows(read(src+'manifest.jsonl')).filter(t=>t.sourceKind==='epro'&&selected.has(t.boardId)&&!isExcludedPcbSource(t))
const attrs=rs=>{
  const map=new Map()
  for(const [k,,parent,key,val] of rs)if(k==='ATTR'){
    if(!map.has(parent))map.set(parent,Object.create(null))
    map.get(parent)[key]=val
  }
  return id=>map.get(id)??{}
}
function parsePage(rs,symbols,meta,source){
  const nc=new Map(rs.filter(t=>t[0]==='ATTR'&&t[3]==='NO_CONNECT'&&t[4]==='yes').map(t=>[t[2],t]))
  const attr=attrs(rs), components=[],wires=[],flags=[],problems=[],shorts=[],blocks=[]
  for(const row of rs){
    const [kind,id,part,x,y,rot,mirror]=row,a=attr(id)
    if(kind==='WIRE'){
      for(const coords of part){
        const points=[]
        for(let j=0;j+1<coords.length;j+=2)points.push({x:coords[j],y:coords[j+1]})
        if(points.length)wires.push({id:id+'-'+wires.length,net:a.NET||'',points})
      }
    }
    if(kind!=='COMPONENT')continue
    if(a['Global Net Name'])flags.push({x,y,net:a['Global Net Name']})
    const dev=meta.devices?.[a.Device],info=dev?.attributes??{}
    const symbol=a.Symbol||info.Symbol,sym=symbols.get(symbol)
    const short=meta.symbols?.[symbol]?.type===22 && meta.symbols[symbol].title==='Short-Symbol'
    if(!a.Designator&&!short)continue
    if(!sym || ![0,90,180,270].includes(rot)|| ![0,1].includes(mirror)){
      problems.push({ref:a.Designator,reason:'unresolved symbol or transform'});continue
    }
    const block=meta.symbols?.[symbol]?.type===17 && sym.some(r=>r[0]==='HEAD'&&r[1]?.symbolType===17)
    const pinAttr=attrs(sym),pins=[]
    let active=false
    for(const pin of sym){
      if(pin[0]==='PART')active=pin[1]===part
      if(!active||pin[0]!=='PIN')continue
      const fields=pinAttr(pin[1])
      // EPRO mirrors the rotated symbol about the page vertical axis.
      const u=pin[4],v=pin[5],r=rot*Math.PI/180
      const px=x+(mirror?-1:1)*(u*Math.cos(r)-v*Math.sin(r)),py=y+v*Math.cos(r)+u*Math.sin(r)
      if(!(fields.NUMBER||(block&&fields.NAME))||!Number.isFinite(px+py)){problems.push({ref:a.Designator,reason:'invalid pin'});continue}
      const tag=nc.get(id+pin[1])
      const noConnectId=tag&&Math.abs(tag[7]-px)<1e-5&&Math.abs(tag[8]-py)<1e-5?tag[1]:undefined
      pins.push({noConnectId,number:fields.NUMBER?String(fields.NUMBER):null,name:String(fields.NAME||''),type:fields['Pin Type'],x:+px.toFixed(5),y:+py.toFixed(5)})
    }
    if(!pins.length)problems.push({ref:a.Designator,reason:'no pins for part '+part})
    if(block){
      blocks.push({id,title:meta.symbols[symbol].title,ref:a.Designator,pins})
      continue
    }
    if(short){
      if(pins.length!==2 || sym.find(r=>r[0]==='HEAD')?.[1]?.symbolType!==22 || info.Footprint)
        problems.push({id,reason:'unverified short symbol'})
      else shorts.push({id,symbol,x,y,rot,pins})
      continue
    }
    components.push({id,uid:a['Unique ID'],device:a.Device,designator:a.Designator,symbol,part,footprintId:a.Footprint||info.Footprint,name:info['Manufacturer Part']||dev?.title||part,
      value:a.Value||info.Value||info['Manufacturer Part']||dev?.title||'',lcscPart:info['Supplier Part'],
      footprint:meta.footprints?.[a.Footprint||info.Footprint]?.title||info['Supplier Footprint']||'',pins,x,y,rotation:rot,mirror})
  }
  // Preserve unnamed connections separately. A geometric crossing alone is not a junction.
  const index=new Map()
  const key=p=>p.x+','+p.y
  for(const w of wires)for(const p of w.points){
    const k=key(p)
    if(!index.has(k))index.set(k,new Set())
    index.get(k).add(w)
  }
  const seen=new Set(),lookup=new Map()
  for(const w of wires){
    if(seen.has(w))continue
    const group=new Set([w]),names=new Set()
    for(const item of group){
      seen.add(item)
      if(item.net)names.add(item.net)
      for(const p of item.points)for(const next of index.get(key(p)))group.add(next)
    }
    for(const f of flags)if([...index.get(key(f))??[]].some(a=>group.has(a)))names.add(f.net)
    if(names.size>1){problems.push({wire:w.id,reason:'ambiguous net',names:[...names]});continue}
    for(const item of group)for(const p of item.points)lookup.set(key(p),{net:[...names][0],wireGroup:w.id})
  }
  for(const c of components)for(const pin of c.pins)Object.assign(pin,lookup.get(key(pin)))
  for(const s of shorts){
    for(const p of s.pins)Object.assign(p,lookup.get(key(p)))
    if(s.pins.some(p=>!p.net))problems.push({id:s.id,reason:'unresolved short endpoints'})
  }
  for(const block of blocks)for(const p of block.pins)Object.assign(p,lookup.get(key(p)))
  return {source,components,wires,flags,shorts,blocks,buses:rs.filter(r=>r[0]==='BUS'),problems}
}

// Derive equivalence from schematic symbols alone. A PCB net must then
// independently match the entire set, including pads on other pages.
function compareShorts(pages,pins,physical){
  const graph=new Map(), evidence=[]
  for(const page of pages)for(const s of page.shorts){
    const [a,b]=s.pins.map(p=>p.net)
    if(!a||!b||a===b)continue
    for(const [u,v] of [[a,b],[b,a]]){
      if(!graph.has(u))graph.set(u,new Set())
      graph.get(u).add(v)
    }
  }
  const seen=new Set()
  for(const n of graph.keys()){
    if(seen.has(n))continue
    const names=new Set([n])
    for(const a of names){
      seen.add(a)
      for(const b of graph.get(a))names.add(b)
    }
    const group=pins.filter(p=>names.has(p.net))
    const net=group[0]?.padNets[0],actual=physical.get(net)
    const exact=group.length>=2 && names.has(net) && actual?.size===group.length &&
      new Set(group.map(p=>p.id)).size===group.length &&
      group.every(p=>p.state!=='unverified_instance'&&p.padNets.length===1&&p.padNets[0]===net&&actual.has(p.id))
    const refs=pages.flatMap(p=>p.shorts.filter(s=>s.pins.every(q=>names.has(q.net))).map(s=>({page:p.source.page,id:s.id})))
    evidence.push({names:[...names],refs,exact,pcbNets:[...new Set(group.flatMap(p=>p.padNets))],ids:group.map(p=>p.id)})
    if(exact)for(const p of group)if(p.state==='different')p.state='short_endpoints'
  }
  return evidence
}
const summary=[]
for(const m of manifest){
  const file=config.sources.find(s=>!isExcludedPcbSource({fileName:s.sourcePath})&&path.basename(s.sourcePath)===m.fileName)?.sourcePath
  if(!file)throw Error('Missing approved source '+m.boardId)
  const buf=fs.readFileSync(file)
  if(crypto.createHash('sha256').update(buf).digest('hex')!==m.sourceHash)throw Error('Changed source '+m.boardId)
  const zip=await JSZip.loadAsync(buf)
  const meta=JSON.parse(await zip.file('project.json').async('string'))
  const names=Object.keys(zip.files)
  const symbols=new Map()
  const pages=[]
  for(const name of names.filter(n=>n.endsWith('.esch'))){
    const rs=rows(await zip.file(name).async('string')),attr=attrs(rs)
    for(const r of rs)if(r[0]==='COMPONENT'){
      const a=attr(r[1]),id=a.Symbol||meta.devices?.[a.Device]?.attributes?.Symbol
      const f=zip.file('SYMBOL/'+id+'.esym')
      if(f && !symbols.has(id))symbols.set(id,rows(await f.async('string')))
    }
    pages.push(parsePage(rs,symbols,meta,{page:name,boardId:m.boardId,familyId:m.familyId,split:m.split,sourceHash:m.sourceHash}))
  }
  const pcb=JSON.parse(read(src+'boards/'+m.boardId+'.geometry.json'))
  if(pcb.sourceHash!==m.sourceHash)throw Error('PCB source mismatch')
  const pins=[],issues=[]
  const tables=await resolveScopes(zip,meta,pages,rows)
  const repeated=[]
  const bridges=[],busEvidence=[],units=[],hierarchy=[],extraConnectedPads=[]
  let duplicateRefs=0
  function compareScope(pages,pads,pcbId){
    const pins=[]
    const physical=new Map()
    for(const [id,nets] of pads)for(const net of nets){
      if(!physical.has(net))physical.set(net,new Set())
      physical.get(net).add(id)
    }
    for(const page of pages)for(const c of page.components)for(const p of c.pins){
      const id=c.designator+'.'+p.number,raw=pads.get(id),nets=[...raw??[]]
      const state=c.unverifiedInstance||pcbId==='unbound'?'unverified_instance':!raw?'absent_pad':nets.length>1?'ambiguous_pad':!p.net?(nets.length?'unresolved_schematic':'unassigned'):nets[0]===p.net?'match':'different'
      const electrical=state==='unassigned'?unwiredPin(c.name,p.number,p.name,!!p.noConnectId):undefined
      pins.push({electrical,noConnectId:p.noConnectId,pcbId,page:page.source.page,id,name:p.name,net:p.net,wireGroup:p.wireGroup,padNets:nets,state})
    }
    bridges.push(...compareShorts(pages,pins,physical).map(b=>({...b,pcbId})))
    if(pages.some(p=>p.blocks.length))busEvidence.push(...verifyBusPorts(pages,pins,physical).map(b=>({...b,pcbId})))
    hierarchy.push(...compareHierarchy(pages,pins,physical).map(b=>({...b,pcbId})))
    const unnamed=new Map()
    for(const pin of pins)if(pin.state!=='unverified_instance' && !pin.net && pin.wireGroup){
      const group=pin.page+'#'+pin.wireGroup
      if(!unnamed.has(group))unnamed.set(group,[])
      unnamed.get(group).push(pin)
    }
    for(const group of unnamed.values()){
      const ids=new Set(group.map(p=>p.id)), net=group[0].padNets[0]
      const actual=physical.get(net)
      if(ids.size>=2 && ids.size===group.length && actual?.size===ids.size && group.every(p=>p.state!=='unverified_instance'&&p.padNets.length===1 && p.padNets[0]===net && actual.has(p.id))){
        for(const pin of group)pin.state='same_endpoints'
      }
    }
    for(const group of unnamed.values()){
      if(group.length!==2)continue
      const pending=group.find(p=>p.state==='unresolved_schematic'&&p.padNets.length===1)
      const missing=group.find(p=>p.state==='absent_pad')
      if(!pending||!missing)continue
      const peerIds=physical.get(pending.padNets[0])
      if(peerIds?.size===2&&peerIds.has(pending.id)){
        pending.conflict={schematicPeer:missing.id,pcbPeer:[...peerIds].find(id=>id!==pending.id)}
        pending.state='peer_conflict'
      }
    }
    let cursor=0
    for(const page of pages)for(const c of page.components){
      const rows=pins.slice(cursor,cursor+c.pins.length)
      cursor+=c.pins.length
      const absent=rows.filter(p=>p.state==='absent_pad')
      const peer=rows.find(p=>p.conflict)?.conflict
      if(absent.length||peer)c.connectionConflict=[
        absent.length&&('同版本 PCB 缺少对应焊盘 × '+absent.length),
        peer&&('对端冲突 '+peer.schematicPeer+' / '+peer.pcbPeer)
      ].filter(Boolean).join('，')
    }
    const refs=pages.flatMap(p=>p.components.map(c=>c.designator))
    for(const ref of new Set(refs)){
      const parts=pages.flatMap(p=>p.components.filter(c=>c.designator===ref))
      if(parts.length===1)continue
      const nums=parts.flatMap(c=>c.pins.map(p=>p.number))
      const allPads=[...pads.keys()].filter(k=>k.startsWith(ref+'.'))
      if(parts.every(c=>c.instance?.uid && c.instance.uid===parts[0].instance.uid && c.symbol===parts[0].symbol && c.pins.length) &&
         new Set(parts.map(c=>c.part)).size===parts.length && nums.length===new Set(nums).size &&
         nums.length===allPads.length && nums.every(n=>pads.has(ref+'.'+n))){
        units.push({pcbId,ref,uid:parts[0].instance.uid,parts:parts.map(c=>c.part),numbers:nums})
      }else duplicateRefs+=parts.length-1
    }
    const schematicIds=new Set(pins.map(p=>p.id))
    extraConnectedPads.push(...[...pads].filter(([k,nets])=>nets.size&&!schematicIds.has(k)).map(([k])=>pcbId?pcbId+'/'+k:k))
    return pins
  }
  if(tables){
    for(const [id,{pads,repetition}] of tables){
      const scopedPages=pages.filter(p=>p.source.pcb===id)
      await inspectPhysical(rows(await zip.file('PCB/'+id+'.epcb').async('string')),zip,scopedPages,meta,rows)
      if(repetition)repeated.push({pcbId:id,...repetition})
      pins.push(...compareScope(scopedPages,pads,id))
    }
    pins.push(...compareScope(pages.filter(p=>!p.source.pcb),new Map(),'unbound'))
  }else{
    const files=names.filter(n=>n.endsWith('.epcb'))
    if(files.length!==1)throw Error('No unique PCB')
    const records=rows(await zip.file(files[0]).async('string'))
    await inspectPhysical(records,zip,pages,meta,rows)
    const archived=singleBoardPads(records,pages)
    pins.push(...compareScope(pages,archived))
  }
  issues.push(...pages.flatMap(p=>p.problems))
  const counts={}
  for(const p of pins)counts[p.state]=(counts[p.state]||0)+1
  const item={scoped:!!tables,boardId:m.boardId,family:m.familyId,split:m.split,pages:pages.length,components:pages.reduce((n,p)=>n+p.components.length,0),
    wires:pages.reduce((n,p)=>n+p.wires.length,0),pins:pins.length,issues:issues.length,counts,duplicateRefs,
    extraConnectedPads:extraConnectedPads.length}
  summary.push(item)
  fs.writeFileSync(dir+'/'+m.boardId+'.json',JSON.stringify({item,pages,pins,extraConnectedPads,bridges,hierarchy,busEvidence,units,repeated},null,2))
  console.log(m.boardId,item.pages,item.components,item.pins,counts.match||0,counts.different||0,issues.length)
}
fs.writeFileSync(dir+'/summary.json',JSON.stringify(summary,null,2))
