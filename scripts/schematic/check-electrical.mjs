/** Electrical evidence report on real R21 data. No client writes. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
import {reviewSchematic} from '../../src/lib/schematicReview.ts'
import {selectionIssues} from '../../src/lib/schematicPages.ts'
const run=process.argv[2]
assert(/^[a-z0-9-]+$/.test(run??''))
const root='.cache/'+run+'/'
const read=p=>JSON.parse(fs.readFileSync(root+p+'.json','utf8'))
const samples=fs.readFileSync(root+'verified.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse)
const used=new Set(samples.flatMap(s=>s.endpoints.map(e=>JSON.stringify([s.boardId,e.page,e.id]))))
const unwired=[],missing=[],peers=[],differences=[],blocked=[],selection=[]
for(const item of read('summary')){
  assert(!isExcludedPcbSource({...item,familyId:item.family}))
  const d=read(item.boardId)
  for(const page of d.pages){
    const scope=page.source
    assert(!isExcludedPcbSource(scope))
    const review=reviewSchematic(page.components)
    const sheetPins=d.pins.filter(p=>p.page===scope.page)
    let cursor=0
    for(const c of page.components){
      const id={...scope,ref:c.designator,component:c.id,part:c.name,code:c.lcscPart}
      const reason=selectionIssues(c)
      if(reason)selection.push({...id,reason,holeEvidence:c.holeEvidence})
      if(c.boardDifference)differences.push({...id,...c.boardDifference})
      const pins=sheetPins.slice(cursor,cursor+c.pins.length)
      cursor+=c.pins.length
      assert.deepEqual(pins.map(p=>p.id),c.pins.map(p=>c.designator+'.'+p.number))
      const reasons=new Set()
      if(c.boardDifference)reasons.add('board_difference')
      for(const p of pins){
        const key={...id,pin:p.id,name:p.name}
        if(p.state==='unassigned'){
          unwired.push({...key,mark:p.noConnectId,...p.electrical})
          if(['block','priority','unmarked'].includes(p.electrical.kind))reasons.add(p.electrical.kind)
          if(p.electrical.kind==='block')assert(review.blockers.some(b=>b.ref===c.designator&&b.reason===p.electrical.reason))
        }
        if(p.state==='peer_conflict'){
          reasons.add(p.state)
          peers.push({...key,wire:p.wireGroup,...p.conflict})
        }
        if(p.state!=='absent_pad')continue
        reasons.add(p.state)
        const num=p.id.slice(c.designator.length+1)
        const pad=c.boardDifference?.padChanges.find(t=>t.number===num)
        const peer=d.pins.find(t=>t.page===p.page&&t.conflict?.schematicPeer===p.id)
        const evidence={...key,schNet:p.net,wire:p.wireGroup,physical:c.boardDifference?.ref,pad}
        if(peer)evidence.peer=peer.conflict
        missing.push(evidence)
      }
      if(reasons.size){
        assert(reason,c.designator)
        blocked.push({...id,reasons:[...reasons]})
        for(const p of pins)assert(!used.has(JSON.stringify([item.boardId,scope.page,p.id])),p.id)
      }
    }
  }
}
const stats=list=>Object.fromEntries(Object.entries(Object.groupBy(list,t=>t.kind)).map(([k,v])=>[k,v.length]))
assert.equal(unwired.length,684)
assert.equal(missing.length,54)
assert.equal(peers.length,1)
const holes=selection.filter(t=>t.holeEvidence)
assert.equal(holes.length,8)
assert.equal(holes.reduce((sum,t)=>sum+t.holeEvidence.pads,0),64)
const conflict=read('physical-544').exceptions.find(x=>x.current==='peer_conflict')
assert.equal(conflict.conflict.pcbPeer,peers[0].pcbPeer)
const peerPart=conflict.evidence.find(e=>peers[0].pcbPeer.startsWith(e.ref+'.'))
assert.equal(peerPart.part,'STM32F103C8T6')
assert.equal(missing.find(t=>t.pin===peers[0].schematicPeer&&t.page===peers[0].page).part,'STM32F103CBT6')
const usb=missing.filter(t=>t.part==='USB-TYPE-C-019')
assert.equal(usb.length,4)
assert(usb.every(t=>t.schNet==='GND'&&t.pad.sameShape&&t.pad.boardNets.length===1&&!t.pad.boardNets[0]))
const emmc=differences.find(t=>t.ref==='U6'&&t.code==='C577444')
assert(emmc.supplier==='C499919'&&emmc.libraryCount===153&&emmc.boardCount===148)
assert.equal(unwired.filter(t=>t.mark).length,665)
assert.equal(unwired.filter(t=>t.kind==='block').length,5)
assert(selection.some(t=>t.ref==='U146'&&t.reason.includes('× 48')))
assert(selection.some(t=>t.reason.includes('C577444 / C499919')))
const result={counts:stats(unwired),marked:unwired.filter(t=>t.mark).length,unwired,missing,peers,peerPart,differences,blocked,selection}
const file=root+'electrical.json',body=JSON.stringify(result,null,2)
if(fs.existsSync(file))assert.equal(fs.readFileSync(file,'utf8'),body)
else fs.writeFileSync(file,body,{flag:'wx'})
console.log(result.counts,'marked',result.marked,'excluded components',blocked.length)
