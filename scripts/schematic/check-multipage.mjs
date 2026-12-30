import assert from 'node:assert/strict'
import fs from 'node:fs'
import {layoutSchematicPages} from '../../src/lib/schematicPages.ts'
import {getSchematicPinAnchors} from '../../src/lib/autoLayoutEngine.ts'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
const run=process.argv[2]
assert(/^[a-z0-9-]+$/.test(run??''))
const root='.cache/'+run+'/'
const read=f=>JSON.parse(fs.readFileSync(root+f+'.json','utf8'))
const results=[]
const dir=root+'previews/'
fs.mkdirSync(dir,{recursive:true})
for(const item of read('summary')){
  if(item.split!=='train'||item.pages<2)continue
  assert(!isExcludedPcbSource({...item,familyId:item.family}))
  const archive=read(item.boardId)
  if(archive.pages.some(p=>p.blocks.length||p.problems.length||p.components.some(c=>c.unverifiedInstance||c.repeatedIds)))continue
  const input=archive.pages.map(p=>({
    pageId:p.source.page,scope:p.source.page.split('/')[1],
    components:[...p.components,...p.shorts.map(s=>({...s,designator:s.id,name:'Short-Symbol',addIntoBom:false,addIntoPcb:false}))]
  }))
  const original=JSON.stringify(input)
  const drawing=layoutSchematicPages(input)
  assert.equal(JSON.stringify(input),original)
  const summary={board:item.boardId,pages:input.length,links:drawing.links.length,selection:drawing.selection.length,pins:0,overlap:0,short:0,missing:0}
  const local=new Map(drawing.localWires.map(w=>[w.id,w.label]))
  assert.equal(local.size,new Set(local.values()).size)
  const fromSource=new Map()
  for(const page of input)for(const c of page.components)for(const a of c.pins){
    if(!a.net||a.net.toUpperCase()==='NC')continue
    const k=JSON.stringify([page.scope,a.net.trim()])
    if(!fromSource.has(k))fromSource.set(k,new Set())
    fromSource.get(k).add(page.pageId)
  }
  assert.deepEqual(drawing.links.map(l=>[JSON.stringify([l.scope,l.net]),l.pageIds]),[...fromSource].filter(([,s])=>s.size>1).map(([k,s])=>[k,[...s]]))
  for(const page of drawing.pages){
    const src=input.find(p=>p.pageId===page.pageId)
    assert.deepEqual(page.components.map(c=>c.sourceId).sort(),src.components.map(c=>c.id).sort())
    const at=(p,w)=>w.points[0].y===p.y&&Math.min(w.points[0].x,w.points[1].x)<=p.x&&p.x<=Math.max(w.points[0].x,w.points[1].x)
    for(const [i,w] of page.wires.entries()){
      assert(w.points.length===2&&w.points[0].y===w.points[1].y)
      for(const v of page.wires.slice(i+1))if(v.net!==w.net&&(v.points.some(p=>at(p,w))||w.points.some(p=>at(p,v))))summary.short++
    }
    for(const [i,c] of page.components.entries()){
      const a=src.components.find(t=>t.id===c.sourceId)
      for(const b of page.components.slice(i+1))if(c.x<b.x+b.width&&b.x<c.x+c.width&&c.y<b.y+b.height&&b.y<c.y+c.height)summary.overlap++
      const anchors=getSchematicPinAnchors(c)
      assert.equal(a.pins.length,anchors.length)
      for(const {pin,tipX:x,tipY:y} of anchors){
        const q=a.pins.find(t=>t.number===pin.number)
        const expected=q.net?.trim()||local.get(JSON.stringify([page.pageId,q.wireGroup]))
        assert.equal(pin.net,expected)
        assert(pin.x===x&&pin.y===y)
        const hits=page.wires.filter(w=>at({x,y},w))
        if(expected&&expected.toUpperCase()!=='NC'&&!hits.some(w=>w.net===expected))summary.missing++
        if(hits.some(w=>w.net!==expected))summary.short++
        summary.pins++
      }
    }
  }
  console.log(JSON.stringify(summary))
  if(summary.overlap+summary.short+summary.missing)process.exitCode=1
  fs.writeFileSync(dir+item.boardId+'.json',JSON.stringify(drawing))
  results.push(summary)
}
assert(results.length)
fs.writeFileSync(dir+'summary.json',JSON.stringify(results,null,2))
import {writePreview} from './write-preview.mjs'
if(!process.exitCode)writePreview(dir,results)
