import type { SchematicComponent, SchematicPin } from '../types/eda'
import { layoutSchematic } from './autoLayoutEngine'
import { partConflict } from './schematicReview'
import { unwiredPin } from './schematicElectrical'

type PagePart = Omit<SchematicComponent,'pins'> & {
  pins: (SchematicPin & {wireGroup?:string,noConnectId?:string})[]
  connectionConflict?:string
  holeEvidence?:{pads:number}
  boardDifference?: {issues:string[],supplier?:string}
}
type PageInput = {pageId:string,scope:string,components:PagePart[]}

export function selectionIssues(c:PagePart){
  const diff=c.boardDifference
  const reasons=[partConflict(c),c.connectionConflict]
  if(diff)reasons.push('图板差异 '+diff.issues.join(', ')+(diff.issues.includes('supplier')?' '+c.lcscPart+' / '+diff.supplier:''))
  if(!/^C[1-9]\d*$/.test(c.lcscPart||''))reasons.push('缺有效物料编码')
  if(!c.footprint)reasons.push('缺封装')
  if(!c.pins.length)reasons.push(c.holeEvidence?'安装孔候选，空网孔焊盘 × '+c.holeEvidence.pads:'无引脚，核实机械属性')
  for(const p of c.pins){
    if(p.net||p.wireGroup)continue
    const risk=unwiredPin(c.name||'',p.number,p.name||'',!!p.noConnectId)
    if(['block','priority','unmarked'].includes(risk.kind))reasons.push(p.number+' '+risk.reason)
  }
  return reasons.filter(Boolean).join(' · ')
}

/** Read-only layout. A scope denotes one schematic in one board instance.
 * Never flatten hierarchy, treat two page-local wire IDs as a named link,
 * or clone a duplicated symbol into another page. */
export function layoutSchematicPages(input:PageInput[]){
  const ids=new Set<string>()
  const nets=new Map<string,Set<string>>()
  const key=(scope:string,net:string)=>JSON.stringify([scope,net])
  const reserved=new Set(input.flatMap(p=>p.components.flatMap(c=>c.pins.map(a=>a.net?.trim()).filter(Boolean))))
  const local=new Map<string,string>()
  const selection:{pageId:string,ref:string,reason:string}[]=[]
  const pages=input.map(({scope,pageId,components})=>{
    if(!pageId||!scope||ids.has(pageId))throw Error('Missing scope or duplicate page ID')
    ids.add(pageId)
    const seen=new Set<string>()
    const parts=components.map(c=>{
      if(!c.id||seen.has(c.id))throw Error('Invalid instance on '+pageId)
      seen.add(c.id)
      if(c.addIntoBom!==false){
        const reason=selectionIssues(c)
        if(reason)selection.push({pageId,ref:c.designator,reason})
      }
      return {...c,pageId,sourceId:c.sourceId||c.id,id:JSON.stringify([pageId,c.id]),pins:c.pins.map(pin=>{
        let net=pin.net?.trim()
        if(net&&net.toUpperCase()!=='NC'){
          const k=key(scope,net)
          if(!nets.has(k))nets.set(k,new Set())
          nets.get(k)!.add(pageId)
        }else if(!net&&pin.wireGroup){
          const k=key(pageId,pin.wireGroup)
          if(!local.has(k)){
            let label=pin.wireGroup
            while(reserved.has(label))label='@'+label
            local.set(k,label)
            reserved.add(label)
          }
          net=local.get(k)
        }
        return {...pin,net}
      })}
    })
    const page=layoutSchematic(parts)
    return {pageId,scope,components:page.components,wires:page.wires.map(w=>({...w,pageId,id:JSON.stringify([pageId,w.id])}))}
  })
  const links=[...nets].filter(([,pages])=>pages.size>1).map(([k,set])=>{
    const [scope,net]=JSON.parse(k) as [string,string]
    return {scope,net,pageIds:[...set]}
  })
  return {pages,links,selection,localWires:[...local].map(([id,label])=>({id,label}))}
}
