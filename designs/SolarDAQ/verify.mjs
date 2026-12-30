import fs from 'node:fs'
import JSZip from 'jszip'
import assert from 'node:assert/strict'
import {parseEproToGeometry} from '../../src/lib/pcbDataset.ts'
const dir='designs/SolarDAQ/',file=dir+'SolarDAQ-A.epro'
const {parts,nets}=JSON.parse(fs.readFileSync(dir+'design.json'))
const z=await JSZip.loadAsync(fs.readFileSync(file))
const rows=async name=>(await z.file(name).async('string')).trim().split('\n').map(JSON.parse)
const meta=JSON.parse(await z.file('project.json').async('string'))
const fields=(rs,id)=>Object.fromEntries(rs.filter(r=>r[0]==='ATTR'&&r[2]===id).map(r=>[r[3],r[4]]))
const pinMap=new Map(),wires=new Set(),refs=new Set()
for(const f of Object.keys(z.files).filter(n=>n.endsWith('.esch'))){
 const page=await rows(f)
 const lines=page.filter(r=>r[0]==='WIRE')
 for(const r of page.filter(r=>r[0]==='COMPONENT')){
  const a=fields(page,r[1])
  assert(!refs.has(a.Designator));refs.add(a.Designator)
  const sym=await rows('SYMBOL/'+a.Symbol+'.esym')
  assert.equal(meta.devices[a.Device].attributes.Footprint,a.Footprint)
  for(const p of sym.filter(p=>p[0]==='PIN')){
   const x=r[3]+p[4],y=r[4]+p[5],id=a.Designator+'.'+fields(sym,p[1]).NUMBER
   assert(x>10&&x<1250&&y>10&&y<840,id)
   const hit=lines.filter(l=>l[2][0][0]===x&&l[2][0][1]===y)
   assert(hit.length<=1&&!pinMap.has(id),id)
   const net=hit.length?fields(page,hit[0][1]).NET:undefined
   if(hit.length){assert(net);wires.add(f+hit[0][1])}
   pinMap.set(id,net)
  }
 }
 assert(lines.every(l=>wires.has(f+l[1])))
}
const {geometry:g,manifestDraft:m}=await parseEproToGeometry(file)
const pcb=g.project.pcb
assert.equal(pcb.footprints.length,parts.length)
assert.equal(refs.size,parts.length)
const bounds=[],touch=[]
for(const c of parts){
 const f=pcb.footprints.find(f=>f.designator===c.ref)
 assert(f&&f.pads.length===c.pads.length)
 for(const p of c.pins){
  const id=c.ref+'.'+p.number
  assert(pinMap.has(id));assert.equal(pinMap.get(id),p.net,id)
  const pads=f.pads.filter(a=>a.number===p.number)
  assert(pads.length||id==='U7.5',id)
  for(const pad of pads)assert.equal(pad.net||undefined,p.net,id)
 }
 for(const p of c.pads){
  const x=c.x+p.x*.0254,y=c.y+p.y*.0254
  let w=p.shape.width*.0254,h=p.shape.height*.0254
  if(p.shape.path){w=f.pads.find(a=>a.number===p.n).width;h=f.pads.find(a=>a.number===p.n).height}
  if(p.angle%180)[w,h]=[h,w]
  assert(x>w/2&&x+w/2<110&&y>h/2&&y+h/2<82,c.ref)
  for(const b of bounds)if(b.ref!==c.ref&&Math.abs(b.x-x)<(w+b.w)/2+.15&&Math.abs(b.y-y)<(h+b.h)/2+.15)touch.push([b.ref,c.ref])
  bounds.push({x,y,w,h,ref:c.ref})
 }
}
const expect=(net,ids)=>{for(const id of ids.split(' '))assert.equal(pinMap.get(id),net,id)}
expect('ESP_RX','U4.30 U5.27');expect('ESP_TX','U4.31 U5.28')
expect('GNSS_RX','U4.12 U6.3');expect('GNSS_TX','U4.13 U6.2')
expect('SDA','U3.4 U7.1 U4.43 R14.2');expect('SCL','U3.5 U7.2 U4.42 R13.2')
expect('SH_P','U3.10 R8.2');expect('SH_N','U3.9 R9.2')
expect('PACK','J2.1 F2.1 R21.1');expect('VBAT_MON','R21.2 U3.8');expect('BAT_S','R5.1 R8.1 F2.2');expect('BAT_SYS','U1.2 U1.3 R5.2 R9.1')
expect('AGND','U8.5 J9.2 R19.1');expect('GND','R19.2 U1.17 U2.15 U5.39')
expect('HX_CLK','U4.14 U8.11');expect('HX_DATA','U4.15 U8.12')
expect('A_P','U8.8 R17.2');expect('A_N','U8.7 R18.2')
assert.deepEqual(parts.filter(c=>['GND','AGND'].every(n=>c.pins.some(p=>p.net===n))).map(c=>c.ref),['R19'])
const report={components:refs.size,pins:pinMap.size,nets:Object.keys(nets).length,wireStubs:wires.size,pads:bounds.length,padBoxProximity:touch,layers:m.layerCount.value,width:m.boardWidthMm.value,height:m.boardHeightMm.value,unconnectedSymbolPins:[...pinMap].filter(([k,n])=>!n).map(([k])=>k),tracks:pcb.tracks?.length,clientERC:null,clientDRC:null}
fs.writeFileSync(dir+'verification.json',JSON.stringify(report,null,2))
console.log({...report,unconnectedSymbolPins:report.unconnectedSymbolPins.length})

