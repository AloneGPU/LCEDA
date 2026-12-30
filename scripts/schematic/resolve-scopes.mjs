import {indexBoard,repeatedBoard} from './physical-index.mjs'
/** Scope references by project.json board binding. Never choose a PCB by match rate. */
export async function resolveScopes(zip,meta,pages,rows){
  const names=Object.keys(zip.files)
  const pcbFiles=names.filter(n=>n.endsWith('.epcb'))
  const hierarchical=pages.some(p=>p.blocks.length)
  if(pcbFiles.length<=1&&!hierarchical)return null
  const overrides=new Map()
  for(const file of names.filter(n=>n.endsWith('.eins'))){
    for(const [type,instance,data] of rows(await zip.file(file).async('string'))){
      if(type!=='OVERRIDE')continue
      const key=JSON.stringify(instance)
      if(overrides.has(key))throw Error('Duplicate instance '+key)
      overrides.set(key,{file,data})
    }
  }
  const bindings=Object.entries(meta.boards||{})
  const targets=new Map()
  for(const [board,b] of bindings){
    const file='PCB/'+b.pcb+'.epcb'
    if(!b.pcb||!b.schematic||!pcbFiles.includes(file))continue
    if(targets.has(b.schematic))throw Error('Multiple targets for '+b.schematic)
    targets.set(b.schematic,{board,pcb:b.pcb,file})
  }
  const children=new Map()
  for(const page of pages){
    const [,root,index]=page.source.page.split('/')
    for(const block of page.blocks){
      const child=meta.boards?.[block.title]?.schematic
      if(!child||!targets.has(root)||targets.has(child)){
        page.problems.push({reason:'unresolved block binding',id:block.id});continue
      }
      const key=[root,'$'+index.split('.')[0]+block.id]
      children.set(child,children.has(child)?null:key)
      block.child=child
    }
  }
  const tables=new Map()
  for(const {pcb,file} of targets.values()){
    const data=rows(await zip.file(file).async('string'))
    const refs=new Map(data.filter(r=>r[0]==='ATTR'&&r[7]==='Designator'&&r[3]).map(r=>[r[3],r[8]]))
    const uid=new Map(),pads=new Map(),owners=new Map(),ambiguous=new Set()
    for(const r of data)if(r[0]==='COMPONENT'&&refs.has(r[1])){
      const ref=refs.get(r[1])
      if(owners.has(ref))ambiguous.add(ref)
      owners.set(ref,r[1]);uid.set(ref,r[7]?.['Unique ID'])
    }
    for(const [kind,parent,num,net] of data){
      if(kind!=='PAD_NET'||!refs.has(parent))continue
      const id=refs.get(parent)+'.'+num
      if(!pads.has(id))pads.set(id,new Set())
      if(net)pads.get(id).add(net)
    }
    const index=indexBoard(data)
    tables.set(pcb,{uid,pads,ambiguous,index,repetition:repeatedBoard(index)})
  }
  for(const page of pages){
    const [,sheet,index]=page.source.page.split('/')
    const instance=children.get(sheet)
    const target=targets.get(instance?.[0]??sheet)
    if(!target){page.problems.push({reason:'unbound schematic'});continue}
    page.source.pcb=target.pcb
    for(const c of page.components)if(!instance&&tables.get(target.pcb).ambiguous.has(c.designator)){
      const t=tables.get(target.pcb)
      const copies=t.index.byRef.get(c.designator)
      if(t.repetition && c.uid && copies.every(o=>o.uid===c.uid&&o.device===c.device)){
        c.repeatedIds=copies.map(o=>o.id)
        continue
      }
      c.unverifiedInstance=true
      page.problems.push({ref:c.designator,reason:'ambiguous physical reference'})
    }
    if(!instance)continue
    const key=[...instance,'$'+index.split('.')[0]]
    const override=overrides.get(JSON.stringify(key))
    for(const c of page.components){
      const attrs=override?.data?.[c.id]
      const ref=attrs?.Designator||c.designator
      if(tables.get(target.pcb).ambiguous.has(ref)||!attrs?.['Unique ID']||tables.get(target.pcb).uid.get(ref)!==attrs['Unique ID']){
        c.unverifiedInstance=true
        page.problems.push({ref:c.designator,reason:'unverified instance',key});continue
      }
      c.instance={key,file:override.file,original:c.designator,uid:attrs['Unique ID']}
      c.designator=ref
    }
  }
  return tables
}

/** Join local names only through actual parent wire groups. Match the entire
 * resulting endpoint set against raw PAD_NET, preserving both original names. */
export function compareHierarchy(pages,pins,physical){
  const evidence=[]
  if(!pages.some(p=>p.blocks.length))return evidence
  const names=new Map(),union=new Map(),paths=new Map()
  function edge(a,b){
    for(const [k,v] of [[a,b],[b,a]]){
      if(!union.has(k))union.set(k,new Set())
      union.get(k).add(v)
    }
  }
  const key=(sheet,name)=>JSON.stringify([sheet,name])
  for(const page of pages)for(const block of page.blocks){
    if(!block.child)continue
    for(const p of block.pins){
      if(!p.wireGroup||!p.name)continue
      const local=key(block.child,p.name)
      const wire=page.source.page+'#'+p.wireGroup
      edge(local,wire)
      if(p.net)edge(wire,key(page.source.page.split('/')[1],p.net))
    }
  }
  for(const p of pins){
    if(!p.net)continue
    const k=key(p.page.split('/')[1],p.net)
    if(!names.has(k))names.set(k,[])
    names.get(k).push(p)
  }
  for(const k of names.keys()){
    if(paths.has(k))continue
    const nodes=new Set([k])
    for(const v of nodes)for(const u of union.get(v)??[])nodes.add(u)
    for(const v of nodes)paths.set(v,true)
    const group=[...nodes].flatMap(v=>names.get(v)??[])
    if(!group.some(p=>p.state==='different'))continue
    const ids=new Set(group.map(p=>p.id)),net=group[0].padNets[0],actual=physical.get(net)
    const exact=!!net && ids.size>=2 && ids.size===group.length && actual?.size===ids.size &&
      group.every(p=>['different','match'].includes(p.state)&&p.padNets.length===1&&p.padNets[0]===net&&actual.has(p.id))
    evidence.push({exact,nodes:[...nodes],ids:[...ids],pcbNets:[...new Set(group.flatMap(p=>p.padNets))]})
    if(exact)for(const p of group)if(p.state==='different')p.state='hierarchy_endpoints'
  }
  return evidence
}

/** Only unbranched two-ended buses with identical explicit range labels. */
export function verifyBusPorts(pages,pins,physical){
  const evidence=[]
  for(const page of pages){
    if(!page.blocks.length)continue // Child-sheet bus graphics are not inter-block links.
    const ports=page.blocks.flatMap(b=>b.pins.map(p=>({...p,child:b.child})))
    for(const [,id,segments] of page.buses){
      const fail=()=>page.problems.push({id,reason:'unverified bus'})
      if(segments.length!==1||segments[0].length<4){fail();continue}
      const points=segments[0]
      const ends=[points.slice(0,2),points.slice(-2)].map(([x,y])=>ports.filter(p=>p.x===x&&p.y===y))
      if(ends.some(a=>a.length!==1||!a[0].child)){fail();continue}
      const [a,b]=ends.map(e=>e[0])
      const m=/^([A-Za-z_]\w*)\[(\d+):(\d+)\]$/.exec(a.name)
      if(!m||a.name!==b.name||a.child===b.child||+m[3]<+m[2]||+m[3]>4096){fail();continue}
      const lanes=[]
      for(let i=+m[2];i<=+m[3];i++){
        const net=m[1]+i,actual=physical.get(net)
        const groups=[a,b].map(p=>pins.filter(q=>q.page.split('/')[1]===p.child&&q.net===net))
        const group=groups.flat(),ids=group.map(p=>p.id)
        const exact=groups.every(g=>g.length)&&ids.length===new Set(ids).size&&actual?.size===ids.length&&
          group.every(p=>p.state==='match'&&actual.has(p.id))
        lanes.push({net,ids,exact:!!exact})
      }
      evidence.push({page:page.source.page,id,ports:[a.child,b.child],range:a.name,lanes})
      if(!lanes.every(l=>l.exact))fail()
    }
  }
  return evidence
}

