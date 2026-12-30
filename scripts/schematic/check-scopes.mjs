/** Independent R21 regression against original archives. No layouts or training writes. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
const run=process.argv[2]
assert(/^[a-z0-9-]+$/.test(run??''))
const dir='.cache/'+run+'/'
const read=p=>fs.readFileSync(p,'utf8')
const json=p=>JSON.parse(read(p))
const rows=s=>s.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const manifest=rows(read('.cache/takeover-clean-final/manifest.jsonl'))
const files=json('.cache/pcb-ml/local-sources.json').sources.filter(s=>!isExcludedPcbSource({fileName:s.sourcePath}))
const samples=rows(read(dir+'verified.jsonl'))
const report=[]
for(const item of json(dir+'summary.json')){
  if(!item.scoped)continue
  const m=manifest.find(r=>r.boardId===item.boardId)
  assert(m&&!isExcludedPcbSource(m))
  const approved=samples.filter(r=>r.boardId===item.boardId)
  if(approved.length)assert.equal(m.split,'train')
  let verified=0
  const data=fs.readFileSync(files.find(f=>path.basename(f.sourcePath)===m.fileName).sourcePath)
  assert.equal(crypto.createHash('sha256').update(data).digest('hex'),m.sourceHash)
  const zip=await JSZip.loadAsync(data)
  const meta=JSON.parse(await zip.file('project.json').async('string'))
  const d=json(dir+item.boardId+'.json')
  let checked=0
  for(const {schematic,pcb} of Object.values(meta.boards)){
    if(!pcb||!schematic)continue
    const records=rows(await zip.file('PCB/'+pcb+'.epcb').async('string'))
    const refs=new Map(records.filter(r=>r[0]==='ATTR'&&r[7]==='Designator').map(r=>[r[3],r[8]]))
    const pads=records.filter(r=>r[0]==='PAD_NET'&&r[3]&&refs.has(r[1])).map(r=>({id:refs.get(r[1])+'.'+r[2],net:r[3]}))
    const panel=d.repeated?.find(p=>p.pcbId===pcb)
    if(panel){
      assert.equal(panel.trainingApproved,false)
      assert.equal(panel.pairs.length*2,records.filter(r=>r[0]==='COMPONENT').length)
      for(const pair of panel.pairs){
        const [a,b]=pair.ids.map(id=>records.find(r=>r[0]==='COMPONENT'&&r[1]===id))
        assert(a&&b&&a!==b&&refs.get(a[1])===pair.ref&&refs.get(b[1])===pair.ref)
        assert.equal(a[7]['Unique ID'],b[7]['Unique ID'])
        assert.equal(Math.abs(a[6]-b[6])%360,180)
        assert(Math.hypot(a[4]+b[4]-2*panel.center[0],a[5]+b[5]-2*panel.center[1])<0.002)
        const signature=id=>records.filter(r=>r[0]==='PAD_NET'&&r[1]===id).map(r=>JSON.stringify(r.slice(2,4))).sort()
        assert.deepEqual(signature(a[1]),signature(b[1]))
      }
    }
    for(const sample of approved.filter(s=>s.pcbId===pcb)){
      assert(!panel&&sample.sourceHash===m.sourceHash&&sample.family===m.familyId)
      const ids=sample.endpoints.map(e=>e.id).sort()
      const group=pads.find(p=>p.id===ids[0])
      assert(group&&group.net)
      assert.deepEqual(pads.filter(p=>p.net===group.net).map(p=>p.id).sort(),ids)
      for(const e of sample.endpoints){
        assert.equal(e.page.split('/')[1],schematic)
        const part=d.pages.find(p=>p.source.page===e.page).components.find(c=>c.designator+'.'+e.pin===e.id)
        const owners=records.filter(r=>r[0]==='COMPONENT'&&r[7]['Unique ID']===part.uid)
        assert.equal(owners.length,1)
        assert.equal(refs.get(owners[0][1]),part.designator)
        assert.equal(meta.devices[part.device].attributes['Supplier Part'],e.part)
        assert.equal(meta.devices[part.device].attributes.Footprint,e.footprintId)
      }
      verified++
    }
    for(const page of d.pages.filter(p=>p.source.pcb===pcb)){
      const sheet=page.source.page.split('/')[1]
      if(sheet!==schematic){
        for(const c of page.components.filter(c=>!c.unverifiedInstance)){
          assert.equal(c.instance.key[0],schematic)
          const instance=rows(await zip.file(c.instance.file).async('string')).find(r=>r[0]==='OVERRIDE'&&JSON.stringify(r[1])===JSON.stringify(c.instance.key))
          assert.equal(instance[2][c.id]['Unique ID'],c.instance.uid)
          assert.equal(instance[2][c.id].Designator||c.instance.original,c.designator)
        }
      }
    }
    for(const p of d.pins.filter(p=>p.pcbId===pcb&&p.state!=='unverified_instance')){
      const actual=[...new Set(pads.filter(a=>a.id===p.id).map(a=>a.net))]
      assert.deepEqual(actual.sort(),[...p.padNets].sort())
      if(p.state==='match')assert.deepEqual(actual,[p.net])
      checked++
    }
    const prove=(net,ids)=>assert.deepEqual(pads.filter(a=>a.net===net).map(a=>a.id).sort(),[...ids].sort())
    for(const b of [...d.hierarchy,...d.bridges].filter(b=>b.exact&&b.pcbId===pcb))prove(b.pcbNets[0],b.ids)
    for(const b of d.busEvidence.filter(b=>b.pcbId===pcb))for(const l of b.lanes)if(l.exact)prove(l.net,l.ids)
  }
  assert.equal(verified,approved.length)
  assert.equal(checked+(item.counts.unverified_instance??0),item.pins)
  if(item.boardId==='epro_9c0b0209a966'){
    assert.equal(d.units[0].numbers.length,100)
    assert.equal(d.busEvidence.flatMap(b=>b.lanes).filter(l=>l.exact).length,51)
    assert.equal(d.hierarchy.filter(h=>h.exact).length,48)
    assert.equal(item.issues+item.duplicateRefs+(item.counts.different??0),0)
  }
  report.push({boardId:item.boardId,checked,quarantined:item.pins-checked,different:item.counts.different??0})
}
assert(report.length)
console.table(report)

// Crosswalk by sheet, symbol instance ID and pin number, never by mutable designator.
const baseline='.cache/r21-verified/'
if(fs.existsSync(baseline+'summary.json')){
  const byPin=d=>{
    const index=new Map()
    const buckets=Object.groupBy(d.pins,row=>row.page)
    for(const page of d.pages)for(const c of page.components)for(const pin of c.pins){
      const row=buckets[page.source.page].shift()
      assert.equal(row.page,page.source.page)
      assert.equal(row.id,c.designator+'.'+pin.number)
      const key=JSON.stringify([page.source.sourceHash,row.page,c.id,pin.number])
      assert(!index.has(key),key)
      index.set(key,row)
    }
    assert.equal(index.size,d.pins.length)
    return index
  }
  const changed=[]
  for(const item of json(baseline+'summary.json')){
    assert(!isExcludedPcbSource({...item,familyId:item.family}))
    const name=item.boardId+'.json'
    const before=byPin(json(baseline+name)),after=byPin(json(dir+name))
    assert.equal(before.size,after.size)
    for(const [key,old] of before){
      const current=after.get(key)
      assert(current)
      if(old.state==='different')changed.push({key:JSON.parse(key),old,current})
    }
  }
  assert.equal(changed.length,529)
  const counts={}
  for(const {current} of changed)counts[current.state]=(counts[current.state]||0)+1
  console.log('Baseline 529',counts)
  const out=dir+'crosswalk-529.json'
  const body=JSON.stringify({counts,changed},null,2)
  if(fs.existsSync(out))assert.equal(read(out),body)
  else fs.writeFileSync(out,body,{flag:'wx'})
}
