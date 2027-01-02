import {indexBoard} from './physical-index.mjs'
const parse=s=>s.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)

// R21 T2z copy of archive-views.mjs (frozen original untouched).
// Root-cause fix from 2301 diagnosis: skip ONLY blank non-electrical PAD_NET
// records (number === '' && !net), while preserving 100% strict pad-ID,
// pad-number, UUID, device, footprint, and net parity checks.
export async function archiveViews(zip,design,allowVerifiedHierarchy=false){
  const meta=JSON.parse(await zip.file('project.json').async('string'))
  const views=[],cache=new Map()
  for(const {schematic,pcb} of Object.values(meta.boards||{})){
    const pages=design.pages.filter(p=>p.source.pcb===pcb)
    const proof=design.hierarchy.filter(h=>h.pcbId===pcb)
    const hierarchical=allowVerifiedHierarchy&&pages.some(p=>p.blocks.length)&&proof.length>0&&
      proof.every(h=>h.exact&&h.pcbNets.length===1)&&pages.every(p=>!p.problems.length)
    if(!pcb||!pages.length||!schematic||pages.some(p=>(!hierarchical&&p.blocks.length)||
      (p.source.page.split('/')[1]!==schematic&&(!hierarchical||p.components.some(c=>!c.instance?.uid)))||
      p.components.some(c=>c.unverifiedInstance||c.repeatedIds)))continue
    const records=parse(await zip.file('PCB/'+pcb+'.epcb').async('string'))
    const {byRef,byUid}=indexBoard(records)
    const raw=[],physical=[],links=new Map()
    let skippedBlankPadNet=0
    for(const [kind,parent,number,net,padId] of records)if(kind==='PAD_NET'){
      if(String(number)===''&&!net){skippedBlankPadNet++;continue}
      if(!links.has(parent))links.set(parent,[])
      links.get(parent).push({number:String(number),net,padId})
    }
    const symbols=pages.flatMap(p=>p.components)
    const refs=new Map(records.filter(r=>r[0]==='ATTR'&&r[7]==='Designator'&&r[3]).map(r=>[r[3],r[8]]))
    for(const [parent,pads] of links)for(const p of pads)if(p.net)raw.push({id:refs.get(parent)+'.'+p.number,net:p.net})
    for(const c of symbols){
      const f=byRef.get(c.designator)?.[0]
      const uid=hierarchical?c.instance?.uid||c.uid:c.uid
      if(!f||byRef.get(c.designator).length!==1||!uid||f.uid!==uid||byUid.get(uid)?.length!==1||
         !c.device||f.device!==c.device||!c.footprintId||f.footprint!==c.footprintId||
         ![f.x,f.y,f.rot].every(Number.isFinite)||![1,2].includes(f.layer))continue
      const attrs=meta.devices?.[c.device]?.attributes
      if(!attrs||attrs.Symbol!==c.symbol||attrs.Footprint!==c.footprintId||attrs['Supplier Part']!==c.lcscPart)continue
      if(!cache.has(f.footprint)){
        const file=zip.file('FOOTPRINT/'+f.footprint+'.efoo')
        cache.set(f.footprint,file?parse(await file.async('string')).filter(t=>t[0]==='PAD'):[])
      }
      const geom=cache.get(f.footprint),pads=links.get(f.id)||[]
      if(!geom.length||geom.length!==pads.length||new Set(geom.map(t=>t[1])).size!==geom.length||
         new Set(pads.map(p=>p.padId)).size!==pads.length||!geom.every(t=>Number.isFinite(t[6])&&Number.isFinite(t[7])&&
          pads.some(p=>p.padId===t[1]&&p.number===String(t[5]))))continue
      physical.push({designator:c.designator,package:f.footprint,pads})
    }
    views.push({pcbId:pcb,pages,pins:design.pins.filter(p=>p.pcbId===pcb),physical,raw,skippedBlankPadNet})
  }
  return views
}
