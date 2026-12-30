/** Compare the original R21 exceptions by sheet/instance/pin, not row position. */
import fs from 'node:fs'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import path from 'node:path'
import crypto from 'node:crypto'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
const run=process.argv[2]
assert(/^[a-z0-9-]+$/.test(run??''))
const base='.cache/r21-scopes7/',root='.cache/'+run+'/'
const read=f=>fs.readFileSync(f,'utf8')
const json=f=>JSON.parse(read(f))
const rows=s=>s.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const manifest=rows(read('.cache/takeover-clean-final/manifest.jsonl'))
const sources=json('.cache/pcb-ml/local-sources.json').sources
const samples=rows(read(root+'verified.jsonl'))
const reserved=manifest.filter(m=>m.split!=='train'&&!isExcludedPcbSource(m))
for(const s of samples){
  const m=manifest.find(a=>a.boardId===s.boardId)
  assert(m&&!isExcludedPcbSource(m)&&s.split==='train'&&m.split==='train'&&m.familyId===s.family&&m.sourceHash===s.sourceHash)
  assert(!reserved.some(r=>r.familyId===s.family||r.sourceHash===s.sourceHash))
}
const key=(b,p,e)=>JSON.stringify([b,p,e])
const approved=new Set(samples.flatMap(s=>s.endpoints.map(e=>key(s.boardId,e.page,e.id))))
const exceptions=[]
for(const item of json(base+'summary.json')){
  const id=item.boardId
  const m=manifest.find(x=>x.boardId===id)
  assert(m&&!isExcludedPcbSource(m))
  const old=json(base+id+'.json'),now=json(root+id+'.json')
  const cases=old.pins.filter(p=>['absent_pad','unverified_instance','unresolved_schematic'].includes(p.state))
  if(!cases.length)continue
  const f=sources.find(s=>!isExcludedPcbSource({fileName:s.sourcePath})&&path.basename(s.sourcePath)===m.fileName)
  const data=fs.readFileSync(f.sourcePath)
  assert.equal(crypto.createHash('sha256').update(data).digest('hex'),m.sourceHash)
  const zip=await JSZip.loadAsync(data)
  const meta=JSON.parse(await zip.file('project.json').async('string'))
  const boards=new Map()
  for(const p of cases){
    const page=now.pages.find(g=>g.source.page===p.page)
    const pcb=p.pcbId??Object.values(meta.boards).find(b=>b.schematic===p.page.split('/')[1])?.pcb
    assert(pcb)
    if(!boards.has(pcb))boards.set(pcb,rows(await zip.file('PCB/'+pcb+'.epcb').async('string')))
    const r=boards.get(pcb)
    const num=p.id.slice(p.id.lastIndexOf('.')+1)
    const c=page.components.find(c=>c.designator+'.'+num===p.id)
    const before=old.pages.find(g=>g.source.page===p.page).components.find(a=>a.id===c.id)
    assert.equal(before.designator,c.designator)
    const [q,...duplicates]=now.pins.filter(t=>t.page===p.page&&t.id===p.id)
    assert(q&&!duplicates.length)
    const getOwners=ref=>r.filter(t=>t[0]==='ATTR'&&t[7]==='Designator'&&t[8]===ref).map(t=>t[3])
    const ref=c.physicalRef||c.designator
    const owners=getOwners(ref)
    const uidRecords=r.filter(t=>t[0]==='COMPONENT'&&c.uid&&t[7]['Unique ID']===c.uid)
    const raw=r.filter(t=>t[0]==='PAD_NET'&&owners.includes(t[1])&&String(t[2])===num)
    assert.deepEqual([...new Set(raw.map(t=>t[3]).filter(Boolean))].sort(),[...q.padNets].sort())
    if(q.state==='absent_pad')assert.equal(raw.length,0)
    else assert(raw.length)
    if(c.physicalRef||c.repeatedIds)assert.deepEqual(uidRecords.map(t=>t[1]).sort(),owners.sort())
    if(c.repeatedIds)assert.equal(owners.length,2)
    if(q.state==='peer_conflict'||q.state==='absent_pad'||c.repeatedIds)assert(!approved.has(key(id,p.page,p.id)))
    const candidates=uidRecords.map(t=>t[1])
    const peer=q.conflict?.pcbPeer
    if(peer)candidates.push(...getOwners(peer.split('.')[0]))
    const evidence=[...new Set([...candidates,...owners])].map(owner=>{
      const a=Object.fromEntries(r.filter(t=>t[0]==='ATTR'&&t[3]===owner).map(t=>[t[7],t[8]]))
      return {owner,ref:a.Designator,device:a.Device,part:meta.devices?.[a.Device]?.attributes?.['Manufacturer Part'],footprint:a.Footprint}
    })
    exceptions.push({id,sourceHash:m.sourceHash,pcb,page:p.page,instance:c.id,pin:p.id,part:c.name,old:p.state,current:q.state,wire:q.wireGroup,conflict:q.conflict,raw,evidence})
  }
}
const count=field=>Object.fromEntries(Object.entries(Object.groupBy(exceptions,x=>x[field])).map(([k,v])=>[k,v.length]))
const totals=count('old')
assert.equal(totals.absent_pad,123)
assert.equal(totals.unresolved_schematic,4)
assert.equal(totals.unverified_instance,417)
const out=root+'physical-544.json'
const body=JSON.stringify({totals,current:count('current'),exceptions},null,2)
if(fs.existsSync(out))assert.equal(read(out),body)
else fs.writeFileSync(out,body,{flag:'wx'})
console.log(count('current'))
