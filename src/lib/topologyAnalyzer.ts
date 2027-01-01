import type {
  EdaProject,
  SchematicComponent,
  TopologyAnalysis,
} from '../types/eda';

const CONTROL_SENSE_PREFIX = /^(PG|PGOOD|SS|SOFTSTART|MON|ADC|SENSE|FB|EN|SHDN|FLT|FAULT|STAT|DET|WAKE|RST|RESET|INT|PWM|CTRL|LED|BTN|KEY|SW_EN)($|_)/i;

export function inferRailNominalVolts(net?: string): number | null {
  if (!net) return null;
  const u = net.trim().toUpperCase().replace(/^\+/, '');
  if (CONTROL_SENSE_PREFIX.test(u)) return null;
  if (/^24V($|_|-)|24V0/.test(u)) return 24;
  if (/^12V($|_|-)|12V0|^BAT_BUS$|^PACK$|^BAT_F$|^VBAT$/.test(u)) return 12;
  if (/^9V($|_|-)|9V0/.test(u)) return 9;
  if (/^5V($|_|-)|5V0|VBUS|USB_5V/.test(u)) return 5;
  if (/^3V3($|_|-)|3\.3V|VDD_3V3|VCC3V3|^V_SD$|^VGPS$|^VIR$|^RTC_VDD$/.test(u)) return 3.3;
  if (/^1V8($|_|-)|1\.8V|VDD1V8/.test(u)) return 1.8;
  if (/^1V2($|_|-)|1\.2V|VDD1V2/.test(u)) return 1.2;
  return null;
}

export function isPowerRailNet(net?: string): boolean {
  if (!net) return false;
  const u = net.trim().toUpperCase().replace(/^\+/, '');
  if (CONTROL_SENSE_PREFIX.test(u)) return false;
  return (
    inferRailNominalVolts(u) !== null ||
    /^(VCC|VDD|VBUS|VIN|VBAT|VSYS|AVDD|DVDD|AVCC|DVCC|V_SD|VGPS|VIR|RTC_VDD|BAT_BUS|PACK|BAT_F)($|_|-)/.test(u)
  );
}

export function isGroundNet(net?: string): boolean {
  if (!net) return false;
  const u = net.toUpperCase();
  return u === 'GND' || u === 'PGND' || u === 'AGND' || u === 'DGND' || u === 'VSS' || u === 'GND_EARTH';
}

function nextDesignatorForPrefix(components: SchematicComponent[], prefix: string): string {
  let maxNum = 0;
  const rx = new RegExp(`^${prefix}(\\d+)`, 'i');
  for (const c of components) {
    const m = c.designator.match(rx);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `${prefix}${maxNum + 1}`;
}

export function suggestPinRole(pinName: string): string {
  const u = pinName.toUpperCase();
  if (/SDA|SCL|I2C/.test(u)) return 'I2C 接口';
  if (/TX|RX|UART|USART/.test(u)) return 'UART 串口';
  if (/MOSI|MISO|SCK|NSS|CS|SPI/.test(u)) return 'SPI 总线';
  if (/ADC|AIN|IN\d/.test(u)) return 'ADC 模拟采样';
  if (/PWM|TIM/.test(u)) return 'PWM / 定时器';
  if (/DP|DM|USB|D\+|D-/.test(u)) return 'USB 数据';
  if (/CAN/.test(u)) return 'CAN 总线';
  if (/SWD|SWCLK|SWDIO|JTAG/.test(u)) return '调试下载口';
  return '通用 GPIO';
}

/**
 * Schematic-informed Circuit Topology Analyzer:
 * Extracts power rails, voltage domains, bus connectivity, MCU pin usage/spare pins,
 * next non-colliding designators, and free PCB placement coordinates so AI agents
 * can design new circuits anchored to an existing schematic & board.
 */
export function analyzeCircuitTopology(project: EdaProject): TopologyAnalysis {
  const comps = project.schematic.components;
  const fps = project.pcb.footprints;

  const netPins = new Map<
    string,
    Array<{ comp: SchematicComponent; pinName: string; pinNum: string; pinType: string }>
  >();

  for (const c of comps) {
    for (const p of c.pins) {
      if (!p.net) continue;
      const list = netPins.get(p.net) ?? [];
      list.push({ comp: c, pinName: p.name, pinNum: p.number, pinType: p.type });
      netPins.set(p.net, list);
    }
  }

  // 1. Power Rails & Voltage Domains
  const powerRails: TopologyAnalysis['powerRails'] = [];
  const domainsSet = new Set<number>();

  for (const [net, peers] of netPins.entries()) {
    if (!isPowerRailNet(net)) continue;
    const nominalVolts = inferRailNominalVolts(net);
    if (nominalVolts !== null) domainsSet.add(nominalVolts);

    const sources = Array.from(
      new Set(
        peers
          .filter((p) => p.pinType === 'POWER_OUT' || p.comp.category === 'CONNECTOR' || p.comp.category === 'POWER')
          .map((p) => p.comp.designator)
      )
    );
    const loads = Array.from(
      new Set(peers.filter((p) => p.pinType === 'POWER_IN').map((p) => p.comp.designator))
    );
    const decouplingCaps = Array.from(
      new Set(
        peers
          .filter(
            (p) =>
              p.comp.category === 'PASSIVE' &&
              p.comp.designator.toUpperCase().startsWith('C') &&
              p.comp.pins.some((cp) => isGroundNet(cp.net))
          )
          .map((p) => p.comp.designator)
      )
    );

    powerRails.push({
      net,
      nominalVolts,
      sources,
      loads,
      decouplingCaps,
    });
  }

  // 2. Bus & Interface Discovery
  const buses: TopologyAnalysis['buses'] = [];
  const allNets = Array.from(netPins.keys());

  const i2cNets = allNets.filter((n) => /SDA|SCL/i.test(n));
  if (i2cNets.length > 0) {
    const devs = Array.from(new Set(i2cNets.flatMap((n) => (netPins.get(n) ?? []).map((p) => p.comp.designator))));
    const hasPullup = i2cNets.some((n) =>
      (netPins.get(n) ?? []).some((p) => p.comp.category === 'PASSIVE' && p.comp.pins.some((cp) => isPowerRailNet(cp.net)))
    );
    buses.push({
      type: 'I2C',
      nets: i2cNets,
      devices: devs,
      notes: hasPullup ? '已检测到上拉电阻' : '未检测到 I2C 上拉电阻，新增 I2C 器件前请补全 4.7kΩ 上拉',
    });
  }

  const spiNets = allNets.filter((n) => /MOSI|MISO|SCK|SCLK|SPI_CS/i.test(n));
  if (spiNets.length > 0) {
    const devs = Array.from(new Set(spiNets.flatMap((n) => (netPins.get(n) ?? []).map((p) => p.comp.designator))));
    buses.push({ type: 'SPI', nets: spiNets, devices: devs, notes: 'SPI 高速同步总线' });
  }

  const uartNets = allNets.filter((n) => /(?:^|_)(?:TX|RX|TXD|RXD|UART)(?:$|_|\d)/i.test(n));
  if (uartNets.length > 0) {
    const devs = Array.from(new Set(uartNets.flatMap((n) => (netPins.get(n) ?? []).map((p) => p.comp.designator))));
    buses.push({ type: 'UART', nets: uartNets, devices: devs, notes: '异步串口通信（注意 TX↔RX 交叉及电平域匹配）' });
  }

  const usbNets = allNets.filter((n) => /USB_D|DP|DM|D\+|D-|CC1|CC2/i.test(n));
  if (usbNets.length > 0) {
    const devs = Array.from(new Set(usbNets.flatMap((n) => (netPins.get(n) ?? []).map((p) => p.comp.designator))));
    buses.push({ type: 'USB', nets: usbNets, devices: devs, notes: 'USB 差分/CC 接口（需 90Ω 差分与 CC 5.1k 下拉）' });
  }

  const canNets = allNets.filter((n) => /CAN_H|CAN_L|CANH|CANL/i.test(n));
  if (canNets.length > 0) {
    const devs = Array.from(new Set(canNets.flatMap((n) => (netPins.get(n) ?? []).map((p) => p.comp.designator))));
    buses.push({ type: 'CAN', nets: canNets, devices: devs, notes: 'CAN 差分总线（终端需 120Ω 匹配）' });
  }

  const swdNets = allNets.filter((n) => /SWDIO|SWCLK|SWD|TCK|TMS/i.test(n));
  if (swdNets.length > 0) {
    const devs = Array.from(new Set(swdNets.flatMap((n) => (netPins.get(n) ?? []).map((p) => p.comp.designator))));
    buses.push({ type: 'SWD', nets: swdNets, devices: devs, notes: 'SWD/JTAG 烧录调试接口' });
  }

  // 3. MCU Pin Map & Spare GPIOs
  const mcuPinMap: TopologyAnalysis['mcuPinMap'] = comps
    .filter((c) => c.category === 'MCU' || c.pins.length >= 6)
    .map((mcu) => {
      const usedPins = mcu.pins
        .filter((p) => p.net && !p.net.toUpperCase().startsWith('NC'))
        .map((p) => ({ number: p.number, name: p.name, net: p.net!, type: p.type }));
      const sparePins = mcu.pins
        .filter((p) => !p.net || p.net.toUpperCase().startsWith('NC'))
        .map((p) => ({
          number: p.number,
          name: p.name,
          type: p.type,
          suggestedRole: suggestPinRole(p.name),
        }));
      return {
        designator: mcu.designator,
        value: mcu.value,
        totalPins: mcu.pins.length,
        usedPins,
        sparePins,
      };
    });

  // 4. Free PCB Placement Slot Finder (grid search avoiding existing footprints)
  const bw = project.board.widthMm || 60;
  const bh = project.board.heightMm || 45;
  let bestSlot = { x: Math.min(bw - 10, 18), y: Math.min(bh - 10, 18) };
  let bestMinDist = -1;

  for (let gx = 10; gx <= Math.max(12, bw - 10); gx += 6) {
    for (let gy = 10; gy <= Math.max(12, bh - 10); gy += 6) {
      if (fps.length === 0) {
        bestSlot = { x: Math.round(bw / 2), y: Math.round(bh / 2) };
        bestMinDist = 999;
        break;
      }
      let minD = Infinity;
      for (const fp of fps) {
        const d = Math.hypot(gx - fp.x, gy - fp.y) - Math.max(fp.width, fp.height) / 2;
        if (d < minD) minD = d;
      }
      if (minD > bestMinDist) {
        bestMinDist = minD;
        bestSlot = { x: gx, y: gy };
      }
    }
    if (bestMinDist === 999) break;
  }

  return {
    projectName: project.name,
    componentCount: comps.length,
    footprintCount: fps.length,
    detectedVoltageDomains: Array.from(domainsSet).sort((a, b) => b - a),
    powerRails,
    buses,
    mcuPinMap,
    nextDesignators: {
      U: nextDesignatorForPrefix(comps, 'U'),
      R: nextDesignatorForPrefix(comps, 'R'),
      C: nextDesignatorForPrefix(comps, 'C'),
      L: nextDesignatorForPrefix(comps, 'L'),
      D: nextDesignatorForPrefix(comps, 'D'),
      J: nextDesignatorForPrefix(comps, 'J'),
      Y: nextDesignatorForPrefix(comps, 'Y'),
    },
    suggestedFreePcbSlot: {
      x: bestSlot.x,
      y: bestSlot.y,
      boardWidthMm: bw,
      boardHeightMm: bh,
    },
  };
}
