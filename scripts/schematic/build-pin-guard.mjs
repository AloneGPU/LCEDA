import fs from 'node:fs'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {connectionBlocks,documentedPin} from '../../src/lib/schematicPinGuard.ts'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'

const src=process.argv[3]??'r21-t1a'
const blind=/^r21-blind[0-9]+$/.test(src)
assert(blind||/^r21-(t1a|unit[0-9]+)$/.test(src))
const root='.cache/'+src+'/'
const run=process.argv[2]
assert(/^r21-guard\d+$/.test(run))
const out='.cache/'+run+'/'
fs.mkdirSync(out)
const hashes=JSON.parse(fs.readFileSync('.cache/r21-v2b/report.json')).hashes
const prior=JSON.parse(fs.readFileSync('.cache/r21-t1a/pin-report.json')).sha256
function verified(path){
  const buf=fs.readFileSync(root+path)
  if(!blind&&!(src.startsWith("r21-unit")&&["train.jsonl","tasks-train.jsonl"].includes(path)))assert.equal(crypto.createHash('sha256').update(buf).digest('hex'),prior[path]??hashes[path])
  return buf.toString('utf8')
}
const rows=p=>verified(p).trim().split(/\r?\n/).map(JSON.parse)
const key=(b,p)=>JSON.stringify([b,p])
for(const split of blind?['blind']:['train','val']){
  const scopes=new Map(), data=[]
  for(const net of rows(split+'.jsonl')){
    assert(net.split===split&&!isExcludedPcbSource(net)&&/^epro_[0-9a-f]{12}$/.test(net.boardId))
    const scope=key(net.boardId,net.pcbId)
    if(!scopes.has(scope)){
      const d=JSON.parse(verified(net.boardId+'.json'))
      const nc=new Map(),symbols=new Map()
      for(const page of d.pages){
        assert(page.source.sourceHash===net.sourceHash&&page.source.split===split&&!isExcludedPcbSource(page.source))
        for(const c of page.components){
          for(const p of c.pins){
            const k=key(page.source.page,c.designator+'.'+p.number)
            if(p.noConnectId)nc.set(k,p.noConnectId)
            if(c.lcscPart)symbols.set(k,{name:p.name,mpn:c.name,footprint:c.footprint,part:c.lcscPart,symbol:c.symbol})
          }
        }
      }
      const pins=d.pins.filter(p=>p.pcbId===net.pcbId).map(p=>({id:p.id,page:p.page,net:p.net,
        wireGroup:p.wireGroup,noConnectId:nc.get(key(p.page,p.id))}))
      assert(pins.length)
      scopes.set(scope,{pins,symbols,nets:new Map(),known:new Set()})
    }
    const s=scopes.get(scope)
    s.nets.set(JSON.stringify(net.endpoints.map(e=>e.id)),net)
    for(const e of net.endpoints)s.known.add(e.id)
  }
  for(const t of rows('tasks-'+split+'.jsonl')){
    const s=scopes.get(key(t.board,t.pcb))
    const net=s.nets.get(JSON.stringify(t.origin))
    const e=net.endpoints.find(e=>e.id===t.target+'.'+e.pin)
    const hidden=new Set(t.origin)
    const componentHidden=new Set()
    for(const n of s.nets.values()){
      if(n.endpoints.some(a=>a.id===t.target+'.'+a.pin))
        for(const a of n.endpoints)componentHidden.add(a.id)
    }
    // Drop evidence for the full held-out net, not just a guessed target pad.
    const known=new Set([...s.known].filter(id=>!hidden.has(id)))
    const pins=s.pins.map(p=>hidden.has(p.id)?{id:p.id,page:p.page,noConnectId:p.noConnectId}:p)
    const blocked=connectionBlocks(pins,known)
    const componentBlocked=connectionBlocks(
      s.pins.map(p=>componentHidden.has(p.id)?{id:p.id,page:p.page,noConnectId:p.noConnectId}:p),
      new Set([...s.known].filter(id=>!componentHidden.has(id))))
    const reasons={},manual={},componentReasons={}
    for(const [i,num] of t.numbers.entries()){
      const id=t.target+'.'+num
      const sheet=t.unitTypes?s.pins.find(p=>p.id===id)?.page:e.page
      const sym=s.symbols.get(key(sheet,id))
      assert(sym&&sym.part===e.part&&sym.symbol===e.symbol,id)
      const proof=documentedPin(sym.mpn??'',sym.footprint??'',num,t.candidates[i].name)
      if(proof)manual[num]=proof
      if(componentBlocked.has(id))componentReasons[num]=componentBlocked.get(id)
      if(blocked.has(id))reasons[num]=blocked.get(id)
    }
    const missing=t.numbers.filter(num=>!s.pins.some(p=>(t.unitTypes||p.page===e.page)&&p.id===t.target+'.'+num))
    const truthBlocked=t.truth.filter(i=>reasons[t.numbers[i]])
    data.push({board:t.board,pcb:t.pcb,target:t.target,origin:t.origin,reasons,componentReasons,manual,missing,truthBlocked})
  }
  fs.writeFileSync(out+split+'.jsonl',data.map(t=>JSON.stringify(t)).join('\n')+'\n')
  console.log(split,data.length,'missing',data.filter(t=>t.missing.length).length,'blocked truth',data.filter(t=>t.truthBlocked.length).length)
}
