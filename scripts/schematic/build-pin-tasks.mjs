import fs from 'node:fs'
import assert from 'node:assert/strict'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
import {isGroundNet,isPowerRailNet,suggestPinRole} from '../../src/lib/topologyAnalyzer.ts'

const run=process.argv[2]
assert(/^r21-[a-z0-9-]+$/.test(run))
const root='.cache/'+run+'/'
const lines=f=>fs.readFileSync(f,'utf8').trim().split(/\r?\n/).map(JSON.parse)
const blind=/^r21-blind[0-9]+$/.test(run)
const manifest=lines(blind?'.cache/'+run+'-input/manifest.jsonl':'.cache/takeover-clean-final/manifest.jsonl').filter(m=>!isExcludedPcbSource(m))
const key=r=>JSON.stringify([r.boardId,r.pcbId,r.endpoints.map(e=>e.id).sort()])
const seen=new Map(), stats={}
const ref=e=>e.id.slice(0,-1-e.pin.length)
function describe(pin){
  const name=String(pin.name??'').trim().toUpperCase()
  return {name,role:isGroundNet(name)?'ground':isPowerRailNet(name)?'power':suggestPinRole(name)}
}
function score(p,peers){
  const opposite=peers.some(q=>/TX/.test(q.name)&&/RX/.test(p.name)||/RX/.test(q.name)&&/TX/.test(p.name))
  const same=peers.some(q=>q.name===p.name)&&/[A-Z]/.test(p.name)
  const match=p.role!=='通用 GPIO'&&peers.some(q=>q.role===p.role)
  const veto=peers.some(q=>q.role==='ground'&&p.role==='power'||q.role==='power'&&p.role==='ground')
  return {...p,opposite,same,match,veto,rule:opposite?3:same?2:match?1:0}
}
for(const split of blind?['blind']:['train','val']){
  const rows=lines(root+split+'.jsonl'),docs=new Map(),tasks=[]
  const s=stats[split]={nets:rows.length,patterns:0,short:0,noPeer:0,excludedTruth:0,queries:0}
  if(split==='train'){
    const all=new Set(rows.map(key)),old=lines('.cache/r21-rules2/verified.jsonl')
    assert(old.every(r=>all.has(key(r))))
    s.retained=old.length
  }
  for(const r of rows){
    const m=manifest.find(x=>x.boardId===r.boardId)
    assert(m&&m.familyId===r.family&&m.sourceHash===r.sourceHash&&m.split===split&&r.split===split)
    assert(!manifest.some(x=>x.split!==split&&(x.familyId===r.family||x.sourceHash===r.sourceHash)))
    const sig=JSON.stringify(r.endpoints.map(e=>[e.part,e.pin]).sort())
    if(seen.has(sig)){assert.equal(seen.get(sig),split);continue}
    seen.set(sig,split);s.patterns++
    if(!docs.has(r.boardId))docs.set(r.boardId,JSON.parse(fs.readFileSync(root+r.boardId+'.json','utf8')))
    const pages=docs.get(r.boardId).pages
    for(const target of new Set(r.endpoints.map(ref))){
      const own=r.endpoints.filter(e=>ref(e)===target),e=own[0]
      const peers=r.endpoints.filter(e=>ref(e)!==target).map(describe)
      if(!peers.length){s.noPeer++;continue}
      const cs=pages.filter(p=>p.source.page===e.page).flatMap(p=>p.components).filter(c=>c.designator===target&&c.lcscPart===e.part&&c.symbol===e.symbol&&c.pins.some(p=>p.number===e.pin))
      assert.equal(cs.length,1,e.id)
      let all=cs[0].pins
      const multi=(blind||split==='train'&&run.startsWith('r21-unit'))&&r.pcbId
      if(multi){
        const uid=c=>c.instance?.uid||c.uid
        const units=pages.filter(p=>p.source.pcb===r.pcbId).flatMap(p=>p.components)
          .filter(c=>c.designator===target&&c.symbol===e.symbol&&c.lcscPart===e.part&&uid(c)===uid(cs[0]))
        assert(units.includes(cs[0])&&uid(cs[0]))
        if(units.length>1)all=units.flatMap(c=>c.pins)
      }
      const pins=all.filter(p=>p.type!=='NC'&&!/^(N\.?C\.?|DNU|DO NOT USE)$/i.test(p.name?.trim()))
      if(pins.length<3){s.short++;continue}
      assert.equal(new Set(pins.map(p=>p.number)).size,pins.length)
      const truth=own.map(x=>pins.findIndex(p=>p.number===x.pin))
      if(truth.includes(-1)){s.excludedTruth++;continue}
      tasks.push({...(all!==cs[0].pins?{unitTypes:pins.map(p=>p.type??"?")}:{ }),family:r.family,board:r.boardId,pcb:r.pcbId,target,origin:r.endpoints.map(x=>x.id),peers,
        numbers:pins.map(p=>p.number),candidates:pins.map(p=>score(describe(p),peers)),truth})
    }
  }
  s.queries=tasks.length
  fs.writeFileSync(root+'tasks-'+split+'.jsonl',tasks.map(x=>JSON.stringify(x)).join('\n')+'\n')
}
console.log(stats)
fs.writeFileSync(root+'task-stats.json',JSON.stringify(stats,null,2))
