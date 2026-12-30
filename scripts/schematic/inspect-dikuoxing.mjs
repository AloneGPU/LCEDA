import assert from 'node:assert/strict'

// Frozen diagnostic only. These paths describe this archive, never training labels
// or universal requirements. Compare both independently parsed sides.
export function inspectDikuoxing(pages,pins) {
  const byId=new Map(pins.map(p=>[p.id,p]))
  const parts=new Map(pages.flatMap(page=>page.components.map(c=>[c.designator,c])))
  const checks=[]
  function path(module, ids, net) {
    const group=ids.split(' ').map(id=>byId.get(id))
    const schematic=new Set(group.map(p=>p.net||p.wireGroup))
    const pcb=new Set(group.map(p=>p.padNets[0]))
    assert.equal(schematic.size,1,ids)
    assert.equal(pcb.size,1,ids)
    assert(group.every(p=>p.padNets.length===1 && (p.net||p.wireGroup)),ids)
    if(net)assert(group.every(p=>p.net===net&&p.padNets[0]===net),ids)
    checks.push({module,ids,schematic:[...schematic][0],pcb:[...pcb][0]})
  }
  path('供电','USB1.2 USB1.11 LDO1.1 LDO1.3 C15.2 C23.2','+5V')
  path('稳压输出','LDO1.5 U1.9 U1.24 U1.36 U1.48 H1.4','3V3')
  path('地','U1.8 U1.23 U1.35 U1.47 LDO1.2 USB1.1 USB1.12 H1.1','GND')
  path('备用电源引出','U1.1 H2.20','VBAT')
  path('下载','U1.34 H1.3','PA13/SWDIO')
  path('下载','U1.37 H1.2','PA14/SWCLK')
  path('复位','U1.7 R14.1 C17.2 SW1.2','NRST')
  path('复位上拉','R14.2 LDO1.5','3V3')
  path('复位接地','SW1.1 C17.1 LDO1.2','GND')
  path('启动','U1.44 R16.2','BOOT0')
  path('启动','U1.20 R15.1','BOOT1')
  path('启动跳线','H3.2 R16.1')
  path('启动跳线','H4.2 R15.2')
  path('跳线高侧','H3.1 H4.1 LDO1.5','3V3')
  path('跳线低侧','H3.3 H4.3 LDO1.2','GND')
  path('高速晶振','U1.5 X3.1 C34.1','OSC_IN')
  path('高速晶振','U1.6 X3.3 C33.2','OSC_OUT')
  path('低速晶振','U1.3 X5.1 C27.2','OSC32_IN')
  path('低速晶振','U1.4 X5.2 C28.2','OSC32_OUT')
  path('晶振接地','X3.2 X3.4 C34.2 C33.1 C27.1 C28.1 LDO1.2','GND')
  path('USB D−','U1.32 USB1.5 USB1.7','USB_D-_PA11')
  path('USB D+','U1.33 USB1.6 USB1.8 R11.1','USB_D+_PA12')
  path('USB 上拉','R11.2 LDO1.5','3V3')
  path('CC1','USB1.4 R10.1')
  path('CC2','USB1.10 R9.1')
  path('CC 下拉','R9.2 R10.2 LDO1.2','GND')
  for(const [refs,value] of [['R9 R10','5.1kΩ'],['R11','1.5kΩ'],['R14 R15 R16','10kΩ'],['C17 C18 C19 C20 C21 C22','100nF'],['C27 C28 C33 C34','12pF'],['X3','8MHz'],['X5','32.768kHz']]){
    for(const ref of refs.split(' '))assert.equal(parts.get(ref).value,value,ref)
  }
  for(const ref of ['C18','C19','C20','C21','C22']){
    path('去耦',ref+'.1 LDO1.2','GND')
    path('去耦',ref+'.2 LDO1.5','3V3')
  }
  return checks
}
