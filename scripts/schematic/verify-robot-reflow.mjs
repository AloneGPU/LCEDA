// Read-only acceptance check against closed/reopened EDA documents.
import fs from 'node:fs'
import assert from 'node:assert/strict'
const dir = process.argv[2] ?? 'designs/TideBot/evidence/hand-v4'
const get = name => JSON.parse(fs.readFileSync(dir+'/'+name+'.json','utf8'))
const parse = doc => doc.src.trimEnd().split(/\r?\n/).map(line=>{
  const i=line.indexOf('||')
  return {...JSON.parse(line.slice(0,i)), b:JSON.parse(line.slice(i+2).replace(/\|$/,''))}
})
const base=get('baseline').docs, post=get('post').docs
assert.deepEqual(post.map(d=>d.id),base.map(d=>d.id))
const sch=get('recheckSch'),pcb=get('recheckPcb'),original=get('sch0')
assert.equal(sch.projName.split('/').at(-1),'robot')
assert.equal(sch.projUuid,original.projUuid)
assert.equal(sch.net,original.net)
assert.notEqual(get('page3').net,original.net,'known detached wire missed')
assert(get('page3').drc.some(d=>d.rule==='CHECKFLOATPIN'))
const warnings=sch.drc.map(d=>d.rule)
const boards=post.map(parse)
const attr=rows=>new Map(rows.filter(r=>r.type==='ATTR'&&r.b.key==='Designator').map(r=>[r.b.parentId,r.b.value]))
const parts=rows=>new Map(rows.filter(r=>r.type==='COMPONENT').map(r=>[r.id,[r.b.partId,r.b.attrs?.DeviceName,r.b.rotation,r.b.isMirror]]))
const low=rows=>Math.min(...rows.filter(r=>r.type==='RECT').map(r=>-Math.max(r.b.dotY1,r.b.dotY2)))
import {verifyPinMotion} from './pin-incidence.mjs'
const anchors=get('anchors')
assert.throws(()=>verifyPinMotion(base[2].src,get('page3').src,anchors[base[2].id]),/Pin contact changed/)
const floors=[],contacts=[]
for(let i=0;i<4;i++){
  contacts.push(verifyPinMotion(base[i].src,post[i].src,anchors[base[i].id]))
  const old=parse(base[i]), now=boards[i]
  assert.deepEqual(parts(old),parts(now))
  assert.deepEqual(attr(old),attr(now))
  floors.push([low(old),low(now)])
  assert(low(now)>190,'Title band overlap')
}
const nets=new Map(), symbols=attr(boards[4])
for(const section of sch.net.replaceAll('\r','').split('\n(\n').slice(1)){
  const [name,...pins]=section.split('\n)')[0].trim().split('\n')
  for(const line of pins){
    const pin=line.trim().split(/\s/)[0]
    assert(!nets.has(pin),'Repeated pin '+pin)
    nets.set(pin,name.trim())
  }
}
const pads=new Map()
for(const {id,b,type} of boards[4]){
  if(type!=='PAD_NET'||!b.padNet)continue
  const [,owner,pin]=JSON.parse(id)
  const k=symbols.get(owner)+'-'+pin
  if(pads.has(k))assert.equal(pads.get(k),b.padNet)
  pads.set(k,b.padNet)
}
const diff=[...new Set([...nets.keys(),...pads.keys()])].filter(k=>nets.get(k)!==pads.get(k))
const drc=pcb.dr.violations.map(d=>d.errorType)
console.log({contacts,floors,components:symbols.size,nets:new Set(nets.values()).size,pins:nets.size,pads:pads.size,diff:diff.length,first:diff.slice(0,5),warnings,drc,vias:pcb.vias,rats:pcb.rat.total})
assert(nets.size>0 && !diff.length)
assert.equal(pcb.rat.total,0)
if(sch.drc.length||pcb.dr.totalCount||pcb.dr.state==='failed'){
  console.error('Native EDA checks outstanding. Release blocked.')
  process.exitCode=2
}

