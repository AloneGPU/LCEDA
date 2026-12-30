import {unwiredPin} from './schematicElectrical'
import type { SchematicComponent } from '../types/eda'

// ST DS5319, figure 8, LQFP48. Only the primary pin function is compared.
const f103 = 'VBAT PC13 PC14 PC15 PD0 PD1 NRST VSSA VDDA PA0 PA1 PA2 PA3 PA4 PA5 PA6 PA7 PB0 PB1 PB2 PB10 PB11 VSS_1 VDD_1 PB12 PB13 PB14 PB15 PA8 PA9 PA10 PA11 PA12 PA13 VSS_2 VDD_2 PA14 PA15 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 VSS_3 VDD_3'.split(' ')
const parts = new Map([['C8734','STM32F103C8T6'],['C2765186','TYPE-C 16PIN 2MD(073)'],['C82942','ME6211C33M5G-N']])
const normalize = (s:string) => s.toUpperCase().replace(/[\s()-]/g,'')

export function partConflict(c:SchematicComponent) {
  const code = c.lcscPart?.trim().toUpperCase() || ''
  const mpn = parts.get(code)
  const text = normalize([c.name,c.value].join(' '))
  if (mpn && !text.includes(normalize(mpn))) return code + ' 对应 ' + mpn + '，当前型号未能确认'
  return c.supplierConflict
}

/** Offline preflight only. Cannot establish live connectivity or client ERC. */
export function reviewSchematic(components:SchematicComponent[]) {
  const blockers: {ref:string,reason:string,pin?:string}[] = []
  if (!components.length) blockers.push({ref:'',reason:'缺少原理图器件及引脚证据'})
  const refs = new Set<string>()
  const nets = new Map<string,Set<string>>()
  for (const c of components) for (const p of c.pins) {
    const net = p.net?.trim()
    if (!net || /^NC$/i.test(net)) continue
    if (!nets.has(net)) nets.set(net,new Set())
    nets.get(net)!.add(c.designator)
  }
  for (const c of components) {
    const ref = c.designator.trim().toUpperCase()
    const fail = (reason:string,pin?:string) => blockers.push({ref,reason,pin})
    if (!ref || refs.has(ref)) fail('位号缺失或重复，需核实多单元映射')
    refs.add(ref)
    if (!/^C[1-9]\d*$/i.test(c.lcscPart?.trim()||'')) fail('缺少有效立创料号')
    const conflict = partConflict(c)
    if (conflict) fail(conflict)
    if (!c.footprint?.trim()) fail('缺少封装')
    const pins = new Map<string,SchematicComponent['pins'][number]>()
    for (const p of c.pins) {
      const id = String(p.number??'').trim().toUpperCase()
      if (!id || pins.has(id)) fail('脚号缺失或重复，需核实符号映射',id)
      if(!p.net?.trim()||p.net.trim().toUpperCase()==='NC'){
        const decision=unwiredPin(c.mpn||c.name||'',id,p.name||'')
        if(decision.kind==='block')fail(decision.reason,id)
      }
      pins.set(id,p)
      if ((p.type==='NC'||/^NC$/i.test(p.name)) && p.net?.trim() && !/^NC$/i.test(p.net.trim())) fail('NC 脚接入 '+p.net,id)
    }
    if (!pins.size) fail('无可核对引脚')
    if (c.lcscPart?.trim().toUpperCase()!=='C8734' && !/STM32F103C8T6/i.test(c.name+' '+c.value)) continue
    if (!/LQFP[\s_-]*48\b/i.test(c.footprint?.replace(/_/g,' ')) || pins.size!==48) fail('需核实 LQFP48 封装及 48 个脚号')
    const net = (n:number)=>pins.get(String(n))?.net?.trim()
    f103.forEach((name,i)=>{
      const id = String(i+1)
      const actual = pins.get(id)?.name?.toUpperCase().trim().split(/[-/\s(]/)[0]
      if (actual!==name && !(name.includes('_') && actual===name.split('_')[0])) fail('DS5319 预期 '+name+'，读到 '+(actual||'空'),id)
    })
    for (const i of [1,8,9,23,24,35,36,44,47,48]) {
      const n = net(i)
      if (!n || (nets.get(n)?.size??0)<2) fail(f103[i-1]+' 缺少外部连接证据',String(i))
    }
    const returns = [8,23,35,47].map(net).filter(Boolean)
    for (const i of [1,9,24,36,48]) {
      const n = net(i)
      if (n && (returns.includes(n)||/^(?:A?GND|VSSA?|\+?5V|VBUS)$/i.test(n))) fail('供电网络异常 '+n,String(i))
    }
    for (const [a,b] of [[3,4],[5,6],[32,33],[34,37]]) {
      if (net(a) && !/^NC$/i.test(net(a)!) && net(a)===net(b)) fail('共网，需确认复用功能及短接风险',a+'/'+b)
    }
    if (/USB[_-]?D(\+|P)/i.test(net(32)||'') || /USB[_-]?D(-|M)/i.test(net(33)||'')) fail('USB D−/D+ 极性疑似颠倒','32/33')
  }
  return {blockers,checkedComponents:components.length,clientErcVerified:false}
}
