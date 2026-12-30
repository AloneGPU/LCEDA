import {inspectDikuoxing} from './inspect-dikuoxing.mjs'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {setPriorsIsolationMode} from '../../src/lib/learnedPriorsRuntime.ts'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
import {reviewSchematic} from '../../src/lib/schematicReview.ts'
import {autoLayoutAndRouteDesign,getSchematicPinAnchors} from '../../src/lib/autoLayoutEngine.ts'
setPriorsIsolationMode(true)
const [run,tag]=process.argv.slice(2)
assert(/^[a-z0-9-]+$/.test(run)&&/^[a-z0-9-]+$/.test(tag))
const root='.cache/'+run+'/'
const summary=JSON.parse(fs.readFileSync(root+'summary.json'))
const results=[]
for(const item of summary) {
  assert(!isExcludedPcbSource({...item,familyId:item.family}))
  const {pages,pins,extraConnectedPads,bridges=[]}=JSON.parse(fs.readFileSync(root+item.boardId+'.json'))
  const result={boardId:item.boardId,split:item.split,trainingApproved:false}
  results.push(result)
  if(item.scoped||!pins.length||item.duplicateRefs||item.issues||extraConnectedPads.length||bridges.some(b=>!b.exact)||
     pins.some(p=>!['match','same_endpoints','short_endpoints','unassigned'].includes(p.state))) {
    result.status='needs_source_review'
    continue
  }
  if(pages.length!==1||pages.some(p=>p.shorts?.length)){
    result.status='structural_comparison_only'
    result.unassigned=pins.filter(p=>p.state==='unassigned').map(p=>p.id)
    result.shortGroups=bridges.length
    continue
  }
  if(item.boardId==='epro_e85b1019a269'){
    result.paths=inspectDikuoxing(pages,pins)
    console.log('checked paths',result.paths.length)
  }
  const page=pages[0]
  assert(!isExcludedPcbSource(page.source))
  // Page-local raw wire IDs stand for unnamed electrical groups only in this isolated preview.
  const components=page.components.map(c=>({...c,pins:c.pins.map(p=>({...p,net:p.net||p.wireGroup}))}))
  const original=new Map(components.flatMap(c=>c.pins.map(p=>[c.designator+'.'+p.number,p.net])))
  assert.equal(original.size,pins.length)
  const review=reviewSchematic(components)
  if(result.paths)assert.deepEqual(review.blockers.map(b=>b.ref).sort(),['LED1','LED2'])
  const {schematicComponents:cs,schematicWires:ws}=autoLayoutAndRouteDesign({stage:'schematic',components,label:item.boardId})
  let stale=0,missing=0,overlaps=0,shorts=0,changed=0
  const segments=ws.flatMap(w=>w.points.slice(1).map((b,i)=>({a:w.points[i],b,net:w.net})))
  const between=(x,a,b)=>x>=Math.min(a,b)&&x<=Math.max(a,b)
  const on=(x,y,s)=>between(x,s.a.x,s.b.x)&&between(y,s.a.y,s.b.y)
  const seen=new Set()
  for(const [i,c] of cs.entries()){
    for(const d of cs.slice(i+1)) if(c.x<d.x+d.width&&c.x+c.width>d.x&&c.y<d.y+d.height&&c.y+c.height>d.y)overlaps++
    for(const {pin,tipX,tipY} of getSchematicPinAnchors(c)){
      const id=c.designator+'.'+pin.number
      if(!original.has(id)||seen.has(id)||original.get(id)!==pin.net)changed++
      seen.add(id)
      if(pin.x!==tipX||pin.y!==tipY)stale++
      if(pin.net&&!segments.some(s=>s.net===pin.net&&on(tipX,tipY,s)))missing++
    }
  }
  for(const [i,s] of segments.entries()){
    assert(s.a.x===s.b.x||s.a.y===s.b.y)
    for(const t of segments.slice(i+1))if(s.net!==t.net&&[s.a,s.b,t.a,t.b].some(p=>on(p.x,p.y,s)&&on(p.x,p.y,t)))shorts++
  }
  changed+=[...original.keys()].filter(id=>!seen.has(id)).length
  const tips=new Set(cs.flatMap(c=>getSchematicPinAnchors(c).map(a=>[a.pin.net,a.tipX,a.tipY].join('|'))))
  const direct=ws.filter(w=>[w.points[0],w.points.at(-1)].every(p=>tips.has([w.net,p.x,p.y].join('|')))).map(w=>w.net)
  Object.assign(result,{status:'diagnostic_only',source:page.source,review,stale,missing,overlaps,shorts,changed,wireCount:ws.length,direct})
  console.log({...result,paths:result.paths?.length})
  if(stale+missing+overlaps+shorts+changed)process.exitCode=1
}
assert(results.some(r=>r.review))
fs.writeFileSync(root+tag+'.json',JSON.stringify(results,null,2),{flag:'wx'})
