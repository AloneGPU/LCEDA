import {archiveViews} from './archive-views.mjs'
/** Structural supervision only. Never use PCB names or pad assignments as input features. */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import assert from 'node:assert/strict'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
import {partConflict} from '../../src/lib/schematicReview.ts'

const [run,tag]=process.argv.slice(2)
assert([run,tag].every(x=>x&&/^[a-z0-9-]+$/.test(x)))
const root='.cache/'+run+'/'
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'))
const summary=read(root+'summary.json')
const base='.cache/takeover-clean-final/'
const manifest=fs.readFileSync(base+'manifest.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse).filter(m=>!isExcludedPcbSource(m))
const reserved=new Set(manifest.filter(m=>m.split!=='train').flatMap(m=>[m.familyId,m.sourceHash]))
const samples=[],reports=[],seen=new Set()
const unique=new Map(),covered=new Set()
const sources=read('.cache/pcb-ml/local-sources.json').sources.filter(s=>!isExcludedPcbSource({fileName:s.sourcePath}))
async function archive(m){
  const file=sources.find(s=>path.basename(s.sourcePath)===m.fileName)
  const buf=fs.readFileSync(file.sourcePath)
  assert.equal(crypto.createHash('sha256').update(buf).digest('hex'),m.sourceHash)
  return JSZip.loadAsync(buf)
}
async function rawPads(m){
  const zip=await archive(m)
  const boards=Object.keys(zip.files).filter(n=>n.endsWith('.epcb'))
  if(boards.length!==1)return new Map()
  const rows=(await zip.file(boards[0]).async('string')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
  const refs=new Map(rows.filter(r=>r[0]==='ATTR'&&r[7]==='Designator').map(r=>[r[3],r[8]]))
  return by(rows.filter(r=>r[0]==='PAD_NET'&&r[3]).map(r=>({id:refs.get(r[1])+'.'+r[2],net:r[3]})),p=>p.net)
}
const by=(rows,key)=>{
  const map=new Map()
  for(const row of rows){
    const k=key(row)
    if(!map.has(k))map.set(k,[])
    map.get(k).push(row)
  }
  return map
}
for(const item of summary){
  const {boardId,split,family}=item
  assert(/^epro_[a-f0-9]{12}$/.test(boardId)&&!isExcludedPcbSource({boardId,familyId:family}))
  const m=manifest.find(x=>x.boardId===boardId)
  assert(m&&m.familyId===family&&m.split===split)
  if(split!=='train'||reserved.has(family)||reserved.has(m.sourceHash))continue
  assert(!seen.has(m.sourceHash))
  seen.add(m.sourceHash)
  const design=read(root+boardId+'.json')
  const views=item.scoped?await archiveViews(await archive(m),design):[design]
  if(!views.length)reports.push({boardId,family,total:0,accepted:0,endpoints:0,bridged:0,rejected:{scoped_review_required:1}})
  for(const view of views){
    const {pages,pins,bridges,pcbId}=view
    const raw=pcbId?by(view.raw,p=>p.net):await rawPads(m)
    if(boardId==='epro_2c7f62aba0a1'){
      const changed=pins.filter(p=>p.state==='short_endpoints')
      assert.equal(changed.length,34)
      assert.equal(bridges.length,18)
      for(const b of bridges){
        assert(b.exact&&b.pcbNets.length===1)
        assert.deepEqual(raw.get(b.pcbNets[0]).map(p=>p.id).sort(),[...b.ids].sort())
      }
      const oldPath='.cache/r21-final/'+boardId+'.json'
      if(fs.existsSync(oldPath)){
        const old=read(oldPath)
        assert(old.pages.every(p=>p.source.sourceHash===m.sourceHash))
        const key=p=>JSON.stringify([p.page,p.id,p.net,p.padNets])
        assert.deepEqual(old.pins.filter(p=>p.state==='different').map(key).sort(),changed.map(key).sort())
      }
      fs.writeFileSync(root+tag+'-34.json',JSON.stringify({boardId,sourceHash:m.sourceHash,comparedToBaseline:fs.existsSync(oldPath),changed,bridges},null,2),{flag:'wx'})
    }
    const pcb=read(base+'boards/'+boardId+'.geometry.json')
    assert.equal(m.sourceHash,pcb.sourceHash)
    const physical=view.physical??pcb.project.pcb.footprints
    const footprints=by(physical,f=>f.designator)
    const actual=by(physical.flatMap(f=>f.pads.filter(p=>p.net).map(p=>({id:f.designator+'.'+p.number,net:p.net}))),p=>p.net)
    const symbols=by(pages.flatMap(p=>p.components),c=>c.designator)
    const checks=by(pins,p=>p.id)
    const aliases=new Map(),unsafe=new Set(),ends=[]
    for(const page of pages){
      const s=page.source
      assert(!isExcludedPcbSource(s)&&s.sourceHash===m.sourceHash&&s.boardId===boardId&&s.split===split&&s.familyId===family)
      for(const b of page.shorts){
        const names=b.pins.map(p=>p.net)
        if(!names.every(Boolean)){names.forEach(n=>unsafe.add(n));continue}
        const merged=new Set(names.flatMap(n=>aliases.get(n)||[n]))
        for(const n of merged)aliases.set(n,[...merged].sort())
      }
      for(const c of page.components)for(const p of c.pins){
        if(!p.net&&!p.wireGroup)continue
        ends.push({page,c,p,id:c.designator+'.'+p.number})
      }
    }
    const groups=by(ends,e=>JSON.stringify(e.p.net?['net',...(aliases.get(e.p.net)||[e.p.net])]:['local',e.page.source.page,e.p.wireGroup]))
    const stats={boardId,pcbId,family,total:groups.size,accepted:0,endpoints:0,bridged:0,rejected:{}}
    const deny=reason=>{stats.rejected[reason]=(stats.rejected[reason]||0)+1}
    function componentOK(c){
      const fs=footprints.get(c.designator)
      if(c.boardDifference||symbols.get(c.designator).length!==1||fs?.length!==1||!c.symbol||!c.footprintId||fs[0].package!==c.footprintId)return false
      const nums=new Set(c.pins.map(p=>p.number))
      return nums.size===c.pins.length&&fs[0].pads.length===nums.size&&new Set(fs[0].pads.map(p=>String(p.number))).size===nums.size&&
        fs[0].pads.every(p=>nums.has(String(p.number)))&&c.pins.every(p=>{
          const rows=checks.get(c.designator+'.'+p.number)
          return rows?.length===1&&!['block','priority','unmarked'].includes(rows[0].electrical?.kind)&&['match','short_endpoints','same_endpoints','unassigned'].includes(rows[0].state)
        })
    }
    for(const group of groups.values()){
      if(group.length<2||new Set(group.map(e=>e.c.designator)).size<2){deny('single_device');continue}
      if(group.some(e=>e.page.problems.some(q=>!q.ref||q.ref===e.c.designator)||unsafe.has(e.p.net)||!e.p.wireGroup||/^NC\.?$/i.test(e.p.name)||e.p.type==='NC')){deny('source');continue}
      if(group.some(e=>!componentOK(e.c))){deny('mapping');continue}
      if(group.some(({c})=>!/^C[1-9]\d*$/.test(c.lcscPart)||!c.name||!c.footprint||partConflict(c))){deny('part');continue}
      const ids=new Set(group.map(e=>e.id))
      const net=checks.get(group[0].id)[0].padNets[0]
      const pads=actual.get(net)
      const rawGroup=raw.get(net)
      if(!rawGroup||rawGroup.length!==ids.size||new Set(rawGroup.map(p=>p.id)).size!==ids.size||
         !rawGroup.every(p=>ids.has(p.id))){deny('raw_pads');continue}
      if(!net||ids.size!==group.length||pads?.length!==ids.size||new Set(pads.map(p=>p.id)).size!==ids.size||
        !pads.every(p=>ids.has(p.id))||!group.every(e=>checks.get(e.id)[0].padNets[0]===net)){deny('endpoints');continue}
      const names=aliases.get(group[0].p.net)
      if(names?.length>1)stats.bridged++
      for(const id of ids){
        const key=JSON.stringify([boardId,pcbId,id])
        assert(!covered.has(key))
        covered.add(key)
      }
      // Positive targets only. Do not treat omitted pins as negative examples.
      // Group repeated part/pin patterns but retain every origin in the audit file.
      const target=group.map(e=>[e.c.lcscPart,e.p.number]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
      const signature=JSON.stringify(target)
      if(!unique.has(signature))unique.set(signature,{target,origins:[]})
      unique.get(signature).origins.push({boardId,pcbId,ids:[...ids].sort()})
      samples.push({boardId,pcbId,family,split,sourceHash:m.sourceHash,scope:'schematic_connectivity_only',
        endpoints:group.map(({page,c,p,id})=>({page:page.source.page,id,part:c.lcscPart,footprintId:c.footprintId,symbol:c.symbol,
          unit:c.part,pin:p.number,name:p.name,x:p.x,y:p.y,wireGroup:p.wireGroup,net:p.net}))})
      stats.accepted++
      stats.endpoints+=ids.size
    }
    reports.push(stats)
    console.log(boardId,stats.accepted,stats.endpoints,stats.bridged,stats.rejected)
  }
}
assert(samples.length)
fs.writeFileSync(root+tag+'-targets.jsonl',[...unique.values()].map(x=>JSON.stringify(x)+'\n').join(''),{flag:'wx'})
console.log('distinct positive part/pin patterns',unique.size)
fs.writeFileSync(root+tag+'.jsonl',samples.map(x=>JSON.stringify(x)+'\n').join(''),{flag:'wx'})
fs.writeFileSync(root+tag+'.json',JSON.stringify(reports,null,2),{flag:'wx'})
console.log('total',samples.length,samples.reduce((n,x)=>n+x.endpoints.length,0))
