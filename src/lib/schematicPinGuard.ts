/** Read-only preflight for a NEW connection. Supply one board scope with
 * the entire requested net removed. No state here authorizes a write. */
export interface ConnectionEvidence {
  id: string
  page: string
  wireGroup?: string | null
  net?: string | null
  noConnectId?: string | null
}
export type PinBlock = 'no_connect' | 'existing_wire' | 'existing_net' | 'ambiguous' | 'known_connection'

export function connectionBlocks(pins: readonly ConnectionEvidence[], known: ReadonlySet<string>) {
  const blocks = new Map<string,PinBlock>()
  const seen = new Set<string>()
  for (const p of pins) {
    if (seen.has(p.id)) {
      blocks.set(p.id,'ambiguous')
      continue
    }
    seen.add(p.id)
    if (p.noConnectId) blocks.set(p.id,'no_connect')
    else if (known.has(p.id)) blocks.set(p.id,'known_connection')
    else if (p.wireGroup) blocks.set(p.id,'existing_wire')
    else if (p.net?.trim()) blocks.set(p.id,'existing_net')
  }
  for (const id of known) if (!blocks.has(id)) blocks.set(id,'known_connection')
  return blocks
}

/** Datasheet roles only. Never infer direction from a symbol whose pins all say IN. */
const audio = 'https://robu-prod-media.s3.ap-south-1.amazonaws.com/uploads/2025/08/C189961.pdf#page=2'
const serial = 'https://ftpmirror.your.org/pub/misc/bitsavers/components/wch/_dataSheets/CH340DS1.PDF#page=2'
const references: Record<string,{source:string, pins:Record<string,[string,string]>}> = {
  'TLV62569DBVR/SOT23-5':{source:'https://www.ti.com/lit/ds/symlink/tlv62569.pdf#page=3',pins:{
    '1':['EN','control'],'2':['GND','ground'],'3':['SW','switch_node'],'4':['VIN','supply'],'5':['FB','feedback']
  }},
  'TPS54302DDCR/SOT-23-6':{source:'https://www.ti.com/lit/ds/symlink/tps54302.pdf#page=3',pins:{
    '1':['GND','ground'],'2':['SW','switch_node'],'3':['VIN','supply'],'4':['FB','feedback'],
    '5':['EN','control'],'6':['BOOT','bootstrap']
  }},
  'INA226AIDGSR/MSOP-10':{source:'https://www.ti.com/lit/ds/symlink/ina226.pdf#page=3',pins:{
    '1':['A1','address'],'2':['A0','address'],'3':['ALERT','alert'],'4':['SDA','bus_data'],'5':['SCL','bus_clock'],
    '6':['VS','supply'],'7':['GND','ground'],'8':['VBUS','voltage_sense'],'9':['IN-','sense_n'],'10':['IN+','sense_p']
  }},
  'MCP4725A0T-E/CH/SOT-23-6':{source:'https://ww1.microchip.com/downloads/en/DeviceDoc/22039d.pdf#page=13',pins:{
    '1':['VOUT','analog_output'],'2':['VSS','ground'],'3':['VDD','supply'],'4':['SDA','bus_data'],
    '5':['SCL','bus_clock'],'6':['A0','address']
  }},
  'STM32F407VET6/LQFP-100':{source:'https://www.st.com/resource/en/datasheet/stm32f407ve.pdf#page=44',pins:{
    '6':['VBAT','backup_supply'],'10':['VSS','ground'],'11':['VDD','supply'],'14':['NRST','reset'],
    '19':['VDD','supply'],'20':['VSSA','ground'],'21':['VREF+','reference'],'22':['VDDA','analog_supply'],
    '27':['VSS','ground'],'28':['VDD','supply'],'37':['PB2-BOOT1(PB2)','strap_gpio'],
    '49':['VCAP_1','regulator_cap'],'50':['VDD','supply'],'73':['VCAP_2','regulator_cap'],
    '74':['VSS','ground'],'75':['VDD','supply'],'94':['BOOT0','strap'],'99':['VSS','ground'],'100':['VDD','supply']
  }},
  'NS4150B/MSOP-8':{source:audio,pins:{
    '1':['CTRL','control'],'2':['BYPASS','bypass'],'3':['INP','audio_in_p'],
    '4':['INN','audio_in_n'],'5':['VON','audio_out_n'],'8':['VOP','audio_out_p'],'6':['VCC','supply'],'7':['GND','ground']
  }},
  'CH340K/ESOP-10':{source:serial,pins:{
    '1':['UD+','usb_p'],'2':['UD-','usb_n'],'10':['V3','usb_supply'],
    '3':['GND','ground'],'4':['DTR#','modem_control'],'5':['CTS#','modem_status'],
    '6':['RTS#','modem_control'],'7':['VCC','supply'],'8':['TXD','serial_tx'],
    '9':['RXD','serial_rx']
  }}
}
export function documentedPin(mpn:string, footprint:string, number:string, name:string) {
  const ref = references[mpn.trim().toUpperCase()+'/'+footprint.split('_')[0].toUpperCase()]
  const entry = ref?.pins[number]
  if (!Array.isArray(entry)) return null
  const [expected,role] = entry
  const actual=name.trim().toUpperCase()
  const alias=mpn==='TLV62569DBVR'&&number==='3'&&actual==='LX' ||
    mpn==='INA226AIDGSR'&&({'6':'VS+','9':'VIN-','10':'VIN+'} as Record<string,string>)[number]===actual
  return {expected,role,source:ref.source,consistent:expected===actual||alias}

}

export interface NamedPin {
  name: string
  role: string
}
export interface CandidateReview {
  available: ReadonlyMap<string,NamedPin>
  occupied: ReadonlyMap<string,PinBlock>
  peers: readonly NamedPin[]
  manuals: ReadonlyMap<string,NonNullable<ReturnType<typeof documentedPin>>>
  indistinguishable: boolean
  choice?: string
}

const sensitive = (p: NamedPin) => ['ground','power'].includes(p.role) ||
  /^(?:[ADP]?GND|VSS|VCC|VDD|VREF|VBUS|VBAT|VSYS|VOUT|VIN|VREG|AVDD|DVDD|VIO|AVCC|DVCC|PVDD|EP$|V[+-]$|RST|NRST|RESET|BOOT|EN$|SWD|SWCLK|JTAG|XIN|XOUT|OSC|XTAL)/i.test(p.name)

/** Triage only. Unknown voltage/direction is never an electrical approval. */
export function reviewPinChoice(input: CandidateReview) {
  const reasons = new Set<string>()
  if (!input.choice) reasons.add('abstained')
  else if (input.occupied.has(input.choice) || !input.available.has(input.choice)) reasons.add('unavailable')
  if (input.indistinguishable) reasons.add('ambiguous_peers')
  if (input.available.size<=1) reasons.add('forced_or_empty')
  if (input.peers.some(sensitive)) reasons.add('critical_peer')
  for (const [num,pin] of input.available) {
    const proof=input.manuals.get(num)
    if (proof && !proof.consistent) reasons.add('datasheet_conflict')
    if (sensitive(pin) || (proof && /supply|ground|bootstrap|reference|regulator_cap|switch_node|feedback/.test(proof.role))) reasons.add('critical_option')
    if (/^(?:CTRL|EN|SHDN|DTR#?|RTS#?|CTS#?|BOOT[01]|NRST|RST|RESET|ALERT|PGOOD)($|[_/])/i.test(pin.name) ||
      (proof && /control|strap|reset|alert/.test(proof.role))) reasons.add('control_option')
  }
  if (input.choice && !input.manuals.has(input.choice)) reasons.add('no_pin_reference')
  // Never expose a high-risk ranking as an actionable pin recommendation.
  const withheld=[...reasons].some(r=>r!=='no_pin_reference')
  return {reasons:[...reasons], withheld, reviewOnlyChoice:withheld?undefined:input.choice,
    requiresManualApproval:true as const, canWrite:false as const}
}
