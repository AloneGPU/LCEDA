/** Unwired pin triage. An intentional no-connect is not an electrical approval. */
export const pinReferences = {
  lm73606:'https://www.ti.com/lit/ds/symlink/lm73606-q1.pdf',
  h743:'https://www.st.com/resource/en/application_note/an4938-getting-started-with-stm32h74xig-and-stm32h75xig-mcu-hardware-development-stmicroelectronics.pdf',
  tps5450:'https://www.ti.com/lit/ds/symlink/tps5450-q1.pdf',
  tps5430:'https://www.ti.com/lit/ds/symlink/tps5430.pdf',
}
export function unwiredPin(mpn:string,number:string,name:string,marked=false){
  const model=mpn.trim().toUpperCase()
  const pin=name.trim().toUpperCase()
  if(model==='LM73606QURNPRQ1'&&pin==='SS/TRK'&&number==='10')
    return {kind:'conditional',reason:'允许悬空使用内部软启动，需确认无需外部跟踪或延长启动时间',source:pinReferences.lm73606}
  if(model==='STM32H743VIH6' && ['VBAT','PDR_ON'].includes(pin)){
    return {kind:'block',reason:pin==='VBAT'?'VBAT 无供电。无独立电池时仍须外部供电，核对 VDD 连接':'PDR_ON 缺少确定电平，核实内部或外部电源监控方案',source:pinReferences.h743}
  }
  if(pin==='ENA'&&number==='5'&&['TPS5450QDDARQ1','TPS5430DDAR'].includes(model))
    return {kind:'conditional',reason:'手册允许悬空使能，仍需确认上电默认开启符合设计',source:model==='TPS5430DDAR'?pinReferences.tps5430:pinReferences.tps5450}
  if(/^(?:VDD|VSS|VCC|VBUS|VPP|GND|AGND|VREF|VBAT|ENA?|PDR_ON|RSTN?|NRST|RESET|BOOT|MODE|DT|N_REG_PU|CC[12]|EXT_EN|SDO\/SA0|SS\/TRK)(?:$|[_#\/0-9])/.test(pin))
    return {kind:'priority',reason:'电源、配置或控制脚缺少连接，核对器件内部偏置与使用模式'}
  if(/^(?:N\.?C\.?|DNU|RFU)(?:$|_)/.test(pin))
    return {kind:'reserved',reason:'符号标为 NC 或保留，按准确封装的手册核对，不能自行接地'}
  if(!marked)return {kind:'unmarked',reason:'未找到与引脚 ID 和坐标同时匹配的无连接标记'}
  return {kind:'intent_only',reason:'图纸明确留空，仍需外设用途或手册确认'}
}
