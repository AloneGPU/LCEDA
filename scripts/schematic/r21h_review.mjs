import fs from 'node:fs'
import assert from 'node:assert/strict'
import {resolveTerminal} from '../../src/lib/connectorIntent.ts'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
const run=process.argv[2]
assert(/^r21-hcontracts\d+$/.test(run))
const dir='.cache/'+run+'/'
const data=JSON.parse(fs.readFileSync(dir+'contracts.json','utf8'))
const all=[]
for(const r of data.rows){
  assert(!isExcludedPcbSource({projectName:r.project}))
  const scope={boardHash:r.source,pcb:r.pcb,ref:r.ref,part:r.part}
  if(r.kind==='module'){
    // The ground anchors are from an existing board, not independent mechanical approval.
    for(const p of data.module.filter(p=>p.ref===r.ref)){
      all.push({...scope,pin:String(p.pin),role:p.expected,source:'C20626143 p.4',provenance:'module',orientationConfirmed:false})
    }
  }else all.push({...scope,pin:r.pin,role:r.observedNet,source:r.source,provenance:'observed',orientationConfirmed:false})
}
const history=data.rows.map(r=>{
  const scope={boardHash:r.source,pcb:r.pcb,ref:r.ref,part:r.part}
  const candidates=all.filter(c=>c.pcb===r.pcb&&c.ref===r.ref)
  const query={...scope,available:[...new Set(candidates.map(c=>c.pin))],occupied:[],role:r.observedNet}
  const result=resolveTerminal(query,all)
  assert(!result.canWrite&&!result.reviewOnlyChoice)
  if(result.evidencePin)assert.equal(result.evidencePin,r.pin)
  return {...scope,actual:r.pin,...result}
})
// Apply abstention to raw blind predictions without consuming their truth or changing the benchmark.
const withheld=[]
for(const i of [21,24,25]){
  const file='.cache/r21-blind'+i
  const parse=p=>fs.readFileSync(p,'utf8').trim().split(/\r?\n/).map(JSON.parse)
  const meta=parse(file+'-input/manifest.jsonl')[0]
  assert(!isExcludedPcbSource(meta))
  const doc=JSON.parse(fs.readFileSync(file+'/'+meta.boardId+'.json','utf8'))
  const key=t=>JSON.stringify([t.board,t.pcb,t.target,t.origin])
  const tasks=new Map(parse(file+'/tasks-blind.jsonl').map(t=>[key(t),t]))
  const guard=new Map(parse('.cache/r21-guard2'+i+'/blind.jsonl').map(t=>[key(t),t]))
  const raw=JSON.parse(fs.readFileSync('.cache/r21-hscore'+i+'/candidate.json','utf8'))
  for(const row of raw){
    const t=tasks.get(key(row))
    if(!t.candidates.every(c=>/^\d+$/.test(c.name)))continue
    const cs=doc.pages.filter(p=>p.source.pcb===t.pcb).flatMap(p=>p.components).filter(c=>c.designator===t.target)
    const audit=resolveTerminal({boardHash:meta.sourceHash,pcb:t.pcb,ref:t.target,part:cs[0]?.name,
      available:t.numbers,occupied:Object.keys(guard.get(key(t)).componentReasons)},all)
    assert(!audit.reviewOnlyChoice&&!audit.canWrite)
    withheld.push({project:meta.projectName,ref:t.target,origin:t.origin,...audit})
  }
}
console.log('archive rows',history.length,'role crosschecks',history.filter(h=>h.evidencePin).length,'blind withheld',withheld.length)
fs.writeFileSync(dir+'review.json',JSON.stringify({history,withheld},null,2))


