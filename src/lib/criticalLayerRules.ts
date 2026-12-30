// Shared by the router and the SI-NO-VIA-01 audit. A search retry
// must not turn a mandatory layer constraint into a cost penalty.
const singleLayerCritical =
  /^(USB_?D[PM]|UD[+-]|USB_[PM]|MCU_TX|MCU_RX|UART\d?_TX|UART\d?_RX|XTAL\w*|OSC_?IN|OSC_?OUT|OSC32_?IN|OSC32_?OUT|HSE_?IN|HSE_?OUT|XIN|XOUT)$/i;

export function forbidsCriticalVia(net: string): boolean {
  return singleLayerCritical.test(net.trim());
}
