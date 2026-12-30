import fs from 'node:fs'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import assert from 'node:assert/strict'
import {parseEproToGeometry} from '../../src/lib/pcbDataset.ts'
const dir='designs/SolarDAQ/'
const {parts,nets}=JSON.parse(fs.readFileSync(dir+'design.json'))
const work=JSON.parse(fs.readFileSync(dir+'workbench.json'))
for(const c of parts){
 const match=work.project.schematic.components.find(p=>p.designator===c.ref)
 assert(match&&match.lcscPart===c.id)
 assert.deepEqual(match.pins.map(p=>[p.number,p.net]),c.pins.map(p=>[p.number,p.net]))
}
const uid=k=>crypto.createHash('sha256').update('SolarDAQ-A-'+k).digest('hex').slice(0,32)
const zip=new JSZip(),sid=uid('SCH'),bid=uid('PCB'),sheets=[]
const meta={config:{title:'SolarDAQ A - PREVIEW',cbbProject:false},boards:{SolarDAQ:{schematic:sid,pcb:bid}},devices:{},symbols:{},footprints:{},schematics:{[sid]:{name:'SolarDAQ',sheets}},pcbs:{[bid]:'SolarDAQ PCB'},panels:{}}
const store=(path,lines)=>zip.file(path,lines.map(l=>JSON.stringify(l)).join('\n')+'\n')
const layers=[...new Map(JSON.parse(fs.readFileSync('.cache/solar-daq/layers.json')).map(l=>[l[1],l])).values()]
for(const l of layers)if(l[1]===15||l[1]===16)l[4]=3
const head=(type,fields={})=>[['DOCTYPE',type,'1.8'],['HEAD',{editorVersion:'2.2.C',importFlag:0,...fields}],['CANVAS',0,0,'mil',5,5,5,5,2.5,2.5,1,0,5],...layers,['ACTIVE_LAYER',1]]
const pcb=head('PCB');for(const l of [1,15,16,2])pcb.push(['LAYER_PHYS',l,'Cu',l<=2?1.378:0.689,0,0,1])
const mil=n=>+(n/.0254).toFixed(4)
const corners=[[0,0],[110,0],[110,82],[0,82]]
for(let i=0;i<4;i++)pcb.push(['LINE','e'+(i+1),0,'',11,...corners[i].map(mil),...corners[(i+1)%4].map(mil),4,0])
for(const n of Object.keys(nets))pcb.push(['NET',n,null,null,1,null,0,null])
let seq=1000
const eid=()=> 'e'+ ++seq
const style=[['LINESTYLE','st1',null,0,null,1,1],['FONTSTYLE','st2',null,null,null,8,0,0,0,0,2,0],['FONTSTYLE','st3',null,null,null,12,0,0,1,0,2,0]]
const schHead=t=>[['DOCTYPE',t,'1.1'],['HEAD',{originX:0,originY:0,version:'2',...(t==='SYMBOL'?{symbolType:2}:{})}]]
const attr=(a,id,k,v,x=null,y=null,show=0,rot=0)=>a.push(['ATTR',eid(),id,k,v,0,show,x,y,rot,'st2',0])
const diagrams=[]
for(const page of new Set(parts.map(c=>c.page))){
 const num=sheets.length+1
 sheets.push({uuid:uid(page),id:num,name:page,display_title:page})
 const S=[...schHead('SCH'),...style,['RECT',eid(),10,840,1250,10,0,0,0,'st1',0],['TEXT',eid(),35,808,0,'SolarDAQ    /    '+page+'    /    A    /    ENGINEERING PREVIEW','st3']]
 const group=parts.filter(p=>p.page===page).sort((a,b)=>b.pins.length-a.pins.length)
 const symbols=[]
 let small=0,big=0
 for(const c of group){
  const {ref,id,mpn,pins,pads}=c,dev=uid('d'+id),sym=uid('s'+id),fp=uid('f'+id),part=mpn+'.1'
  const bigPart=pins.length>4
  const x=bigPart?305+big++*620:145+(small%5)*240
  const y=bigPart?580:329-Math.floor(small++/5)*92
  const N=Math.ceil(pins.length/2),w=bigPart?100:46,h=bigPart?N*8+8:24
  const coords=pins.map((p,i)=>({...p,side:i<N?-1:1,sx:(i<N?-1:1)*(w+10),sy:((N-1)*8-(i%N)*16)}))
  symbols.push({ref,value:c.value,x,y,w,h,pins:coords})
  if(!meta.devices[dev]){
   meta.devices[dev]={uuid:dev,title:mpn,description:c.fp,symbol_type:2,attributes:{Symbol:sym,Footprint:fp,Designator:ref.replace(/\d+$/,'?'),Supplier:'LCSC','Supplier Part':id,'Manufacturer Part':mpn,Manufacturer:c.manufacturer,Datasheet:c.source,Value:c.value,'Add into BOM':'yes','Convert to PCB':'yes'}}
   meta.symbols[sym]={uuid:sym,title:mpn,display_title:mpn,type:2,docType:2}
   meta.footprints[fp]={uuid:fp,title:c.fp,display_title:c.fp}
   const symbol=[...schHead('SYMBOL'),['PART',part,{BBOX:[-w-10,-h,w+10,h]}],...style,['RECT',eid(),-w,h,w,-h,0,0,0,'st1',0]]
   for(const p of coords){
    const k=eid()
    symbol.push(['PIN',k,1,null,p.sx,p.sy,10,p.side<0?0:180,null,0,0])
    attr(symbol,k,'NAME',p.name||p.number,p.side<0?-w+5:w-54,p.sy+2,1)
    attr(symbol,k,'NUMBER',p.number,p.sx-4,p.sy+4,1)
    attr(symbol,k,'Pin Type',p.type||'Undefined')
   }
   store('SYMBOL/'+sym+'.esym',symbol)
   const foot=head('FOOTPRINT',{uuid:fp,title:c.fp})
   for(const p of pads){
    const a=p.shape
    const shape=a.path?['POLYGON',a.path]:[a.padType,a.width,a.height,...(a.radius==null?[]:[a.radius])]
    foot.push(['PAD',eid(),0,'',p.layer,p.n,p.x,p.y,p.angle,['ROUND',p.hole?.width||0,p.hole?.height||0],shape,[],0,0,0,1,0,2,2,0,0,0])
   }
   store('FOOTPRINT/'+fp+'.efoo',foot)
  }
  const sc=eid(),pcbId=eid(),unique='gge'+ref
  S.push(['COMPONENT',sc,part,x,y,0,0,{},0])
  for(const [k,v] of Object.entries({Device:dev,Symbol:sym,Footprint:fp,'Unique ID':unique,'Supplier Part':id}))attr(S,sc,k,v)
  attr(S,sc,'Designator',ref,x-w,y+h+18,1)
  attr(S,sc,'Value',c.value,x-w,y+h+7,1)
  pcb.push(['COMPONENT',pcbId,0,1,mil(c.x),mil(c.y),0,{'Unique ID':unique,'Reuse Block':'','Group ID':'','Channel ID':'$'+num+sc},0])
  for(const [k,v] of Object.entries({Device:dev,Footprint:fp,Designator:ref}))pcb.push(['ATTR',eid(),0,pcbId,3,mil(c.x),mil(c.y+1.4),k,v,0,k==='Designator'?1:0,'default',28,4,0,0,3,0,0,0,0,false])
  for(const p of coords){
    if(!p.net)continue
    const a=x+p.sx,b=y+p.sy,t=a+20*p.side,k='w'+ ++seq
    S.push(['WIRE',k,[[a,b,t,b]],'st1',0])
    attr(S,k,'NET',p.net,t+(p.side<0?-p.net.length*5-2:2),b+2,1)
    pcb.push(['PAD_NET',pcbId,p.number,p.net,eid(),0])
  }
 }
 diagrams.push({page,symbols})
 store('SHEET/'+sid+'/'+num+'.esch',S)
}
store('PCB/'+bid+'.epcb',pcb)
zip.file('project.json',JSON.stringify(meta,null,2))
fs.writeFileSync(dir+'pages.json',JSON.stringify(diagrams))
fs.writeFileSync(dir+'SolarDAQ-A.epro',await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}))
const {geometry:g,manifestDraft:m}=await parseEproToGeometry(dir+'SolarDAQ-A.epro')
console.log('readback',g?.project.pcb.footprints.length,m.boardWidthMm,m.boardHeightMm,m.layerCount)
if(g)fs.writeFileSync('.cache/solar-daq/readback.json',JSON.stringify(g.project.pcb))

