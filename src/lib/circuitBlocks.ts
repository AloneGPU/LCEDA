import type {
  CircuitBlockSummary,
  DesignDrawingAction,
  EdaProject,
  PcbFootprint,
  PcbTrack,
  SchematicComponent,
  SchematicWire,
} from '../types/eda';
import { formatInvokeCommand, LcedaScripts } from './lcedaCli';
import { analyzeCircuitTopology } from './topologyAnalyzer';

export interface CircuitBlockInstantiateOptions {
  blockId: string;
  project: EdaProject | null;
  targetRail?: string;
  signalNetA?: string;
  signalNetB?: string;
  anchorX?: number;
  anchorY?: number;
  mode?: 'new_project' | 'append';
}

interface InternalBlockDef {
  summary: CircuitBlockSummary;
  build: (ctx: {
    prefixIdx: Record<string, number>;
    allocDes: (prefix: string) => string;
    schX: number;
    schY: number;
    pcbX: number;
    pcbY: number;
    targetRail: string;
    signalNetA: string;
    signalNetB: string;
  }) => {
    components: SchematicComponent[];
    wires: SchematicWire[];
    footprints: PcbFootprint[];
    tracks: PcbTrack[];
  };
}

function makeRectPads(
  pins: SchematicComponent['pins'],
  fpW: number,
  fpH: number
): PcbFootprint['pads'] {
  const half = Math.max(1, Math.ceil(pins.length / 2));
  return pins.map((p, i) => {
    const isLeft = i < half;
    const sideIdx = isLeft ? i : i - half;
    const step = half > 1 ? (fpH * 0.72) / (half - 1) : 0;
    return {
      number: p.number,
      net: p.net,
      x: Number((isLeft ? -fpW * 0.42 : fpW * 0.42).toFixed(2)),
      y: Number((half === 1 ? 0 : -fpH * 0.36 + sideIdx * step).toFixed(2)),
      width: Number(Math.min(1.1, Math.max(0.4, fpW * 0.28)).toFixed(2)),
      height: Number(Math.min(0.95, Math.max(0.4, fpH * 0.2)).toFixed(2)),
      shape: 'rect',
    };
  });
}

function makeTwoPinPassive(
  designator: string,
  name: string,
  value: string,
  lcscPart: string,
  footprint: string,
  net1: string,
  net2: string,
  schX: number,
  schY: number,
  pcbX: number,
  pcbY: number,
  p1Type: SchematicComponent['pins'][number]['type'] = 'IO'
): { comp: SchematicComponent; fp: PcbFootprint } {
  const pins: SchematicComponent['pins'] = [
    { number: '1', name: '1', type: p1Type, net: net1 },
    { number: '2', name: '2', type: net2 === 'GND' ? 'GND' : 'IO', net: net2 },
  ];
  return {
    comp: {
      id: `blk-sch-${designator}-${Date.now()}`,
      designator,
      name,
      value,
      lcscPart,
      footprint,
      category: 'PASSIVE',
      x: schX,
      y: schY,
      width: 58,
      height: 30,
      pins,
    },
    fp: {
      id: `blk-pcb-${designator}-${Date.now()}`,
      designator,
      name: value,
      package: footprint,
      x: Number(pcbX.toFixed(2)),
      y: Number(pcbY.toFixed(2)),
      rotation: 0,
      layer: 'TOP',
      width: 1.8,
      height: 1.1,
      pads: [
        { number: '1', net: net1, x: -0.75, y: 0, width: 0.75, height: 0.9, shape: 'rect' },
        { number: '2', net: net2, x: 0.75, y: 0, width: 0.75, height: 0.9, shape: 'rect' },
      ],
    },
  };
}

const CIRCUIT_BLOCKS: Record<string, InternalBlockDef> = {
  usb_typec_5v: {
    summary: {
      id: 'usb_typec_5v',
      name: 'USB Type-C 5V 供电与 ESD 防护模块',
      category: 'INTERFACE',
      description: '16Pin Type-C 接口 + 双 5.1kΩ CC1/CC2 下拉电阻（兼容 C-to-C PD 供电）+ USBLC6-2SC6 USB ESD 防护。',
      requiredRails: [],
      providedRails: ['VBUS_5V', 'GND'],
      keyParts: [
        { role: 'Type-C 座', part: 'TYPE-C-31-M-12', lcscPart: 'C165948', footprint: 'USB-C-SMD_16P' },
        { role: 'CC 下拉 ×2', part: '5.1kΩ 0603', lcscPart: 'C25905', footprint: 'R0603' },
        { role: 'USB ESD', part: 'USBLC6-2SC6', lcscPart: 'C7519', footprint: 'SOT-23-6' },
      ],
      designNotes: [
        'CC1 与 CC2 必须各自独立经 5.1kΩ 电阻接地，严禁短接共用单电阻',
        'USB_DP/USB_DM 走线按 90Ω 差分对控制，长度误差 < 0.5mm',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY }) => {
      const jDes = allocDes('J');
      const rCc1 = allocDes('R');
      const rCc2 = allocDes('R');
      const uEsd = allocDes('U');

      const jPins: SchematicComponent['pins'] = [
        { number: 'A4', name: 'VBUS', type: 'POWER_OUT', net: 'VBUS_5V' },
        { number: 'A5', name: 'CC1', type: 'IO', net: 'USB_CC1' },
        { number: 'B5', name: 'CC2', type: 'IO', net: 'USB_CC2' },
        { number: 'A6', name: 'DP', type: 'IO', net: 'USB_DP' },
        { number: 'A7', name: 'DM', type: 'IO', net: 'USB_DM' },
        { number: 'A1', name: 'GND', type: 'GND', net: 'GND' },
      ];
      const jComp: SchematicComponent = {
        id: `blk-sch-${jDes}`,
        designator: jDes,
        name: 'TYPE-C_16P',
        value: 'USB-C-16P',
        lcscPart: 'C165948',
        footprint: 'USB-C-SMD_16P',
        category: 'CONNECTOR',
        x: schX,
        y: schY,
        width: 120,
        height: 115,
        pins: jPins,
      };
      const jFp: PcbFootprint = {
        id: `blk-pcb-${jDes}`,
        designator: jDes,
        name: 'USB-C-16P',
        package: 'USB-C-SMD_16P',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 9.0,
        height: 7.4,
        pads: makeRectPads(jPins, 9.0, 7.4),
      };

      const cc1 = makeTwoPinPassive(rCc1, 'RES_0603', '5.1k', 'C25905', 'R0603', 'USB_CC1', 'GND', schX + 150, schY - 25, pcbX + 6.5, pcbY - 2.2);
      const cc2 = makeTwoPinPassive(rCc2, 'RES_0603', '5.1k', 'C25905', 'R0603', 'USB_CC2', 'GND', schX + 150, schY + 20, pcbX + 6.5, pcbY + 2.2);

      const esdPins: SchematicComponent['pins'] = [
        { number: '1', name: 'IO1', type: 'IO', net: 'USB_DP' },
        { number: '2', name: 'GND', type: 'GND', net: 'GND' },
        { number: '3', name: 'IO2', type: 'IO', net: 'USB_DM' },
        { number: '5', name: 'VBUS', type: 'POWER_IN', net: 'VBUS_5V' },
      ];
      const esdComp: SchematicComponent = {
        id: `blk-sch-${uEsd}`,
        designator: uEsd,
        name: 'USBLC6-2SC6',
        value: 'USBLC6-2SC6',
        lcscPart: 'C7519',
        footprint: 'SOT-23-6',
        category: 'INTERFACE',
        x: schX + 150,
        y: schY + 75,
        width: 115,
        height: 85,
        pins: esdPins,
      };
      const esdFp: PcbFootprint = {
        id: `blk-pcb-${uEsd}`,
        designator: uEsd,
        name: 'USBLC6-2SC6',
        package: 'SOT-23-6',
        x: pcbX + 7.5,
        y: pcbY + 6.5,
        rotation: 0,
        layer: 'TOP',
        width: 3.0,
        height: 2.9,
        pads: makeRectPads(esdPins, 3.0, 2.9),
      };

      return {
        components: [jComp, cc1.comp, cc2.comp, esdComp],
        wires: [
          { id: `w-cc1-${Date.now()}`, net: 'USB_CC1', points: [{ x: schX + 120, y: schY + 24 }, { x: schX + 150, y: schY - 12 }] },
          { id: `w-cc2-${Date.now()}`, net: 'USB_CC2', points: [{ x: schX + 120, y: schY + 42 }, { x: schX + 150, y: schY + 32 }] },
        ],
        footprints: [jFp, cc1.fp, cc2.fp, esdFp],
        tracks: [
          { id: `trk-vbus-${Date.now()}`, net: 'VBUS_5V', layer: 'TOP', widthMm: 0.6, points: [{ x: pcbX, y: pcbY }, { x: pcbX + 7.5, y: pcbY + 6.5 }] },
          { id: `trk-dp-${Date.now()}`, net: 'USB_DP', layer: 'TOP', widthMm: 0.25, points: [{ x: pcbX + 2, y: pcbY + 2 }, { x: pcbX + 6.5, y: pcbY + 6.0 }] },
          { id: `trk-dm-${Date.now()}`, net: 'USB_DM', layer: 'TOP', widthMm: 0.25, points: [{ x: pcbX + 2, y: pcbY + 2.6 }, { x: pcbX + 6.5, y: pcbY + 6.6 }] },
        ],
      };
    },
  },

  ldo_ams1117_3v3: {
    summary: {
      id: 'ldo_ams1117_3v3',
      name: 'AMS1117-3.3V 稳压 LDO 电源模块',
      category: 'POWER',
      description: '5V 转 3.3V (1A) 线性稳压，含输入 10uF 与输出 10uF+100nF 滤波去耦电容。',
      requiredRails: ['VBUS_5V'],
      providedRails: ['3V3'],
      keyParts: [
        { role: 'LDO 稳压', part: 'AMS1117-3.3', lcscPart: 'C6186', footprint: 'SOT-223' },
        { role: '输入/输出储能 ×2', part: '10uF 0805', lcscPart: 'C15850', footprint: 'C0805' },
        { role: '高频去耦', part: '100nF 0603', lcscPart: 'C14663', footprint: 'C0603' },
      ],
      designNotes: [
        'AMS1117-3.3 输出电容不可省略，推荐使用 10uF 陶瓷/钽电容防自激',
        '输入/输出电源主干线宽 >= 0.5mm，SOT-223 TAB 散热焊盘就近铺铜',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail }) => {
      const vinRail = targetRail || 'VBUS_5V';
      const uDes = allocDes('U');
      const cIn = allocDes('C');
      const cOut = allocDes('C');
      const cHf = allocDes('C');

      const pins: SchematicComponent['pins'] = [
        { number: '3', name: 'VIN', type: 'POWER_IN', net: vinRail },
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'VOUT', type: 'POWER_OUT', net: '3V3' },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'AMS1117-3.3',
        value: 'AMS1117-3.3',
        lcscPart: 'C6186',
        footprint: 'SOT-223',
        category: 'POWER',
        x: schX + 70,
        y: schY,
        width: 115,
        height: 75,
        pins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'AMS1117-3.3',
        package: 'SOT-223',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 6.7,
        height: 7.0,
        pads: makeRectPads(pins, 6.7, 7.0),
      };

      const cinP = makeTwoPinPassive(cIn, 'CAP_0805', '10uF', 'C15850', 'C0805', vinRail, 'GND', schX - 10, schY + 12, pcbX - 5.2, pcbY, 'POWER_IN');
      const coutP = makeTwoPinPassive(cOut, 'CAP_0805', '10uF', 'C15850', 'C0805', '3V3', 'GND', schX + 205, schY + 5, pcbX + 5.2, pcbY - 1.5, 'POWER_IN');
      const chfP = makeTwoPinPassive(cHf, 'CAP_0603', '100nF', 'C14663', 'C0603', '3V3', 'GND', schX + 205, schY + 48, pcbX + 5.2, pcbY + 2.0, 'POWER_IN');

      return {
        components: [uComp, cinP.comp, coutP.comp, chfP.comp],
        wires: [
          { id: `w-vin-${Date.now()}`, net: vinRail, points: [{ x: schX + 48, y: schY + 15 }, { x: schX + 70, y: schY + 25 }] },
          { id: `w-3v3-${Date.now()}`, net: '3V3', points: [{ x: schX + 185, y: schY + 25 }, { x: schX + 205, y: schY + 25 }] },
        ],
        footprints: [uFp, cinP.fp, coutP.fp, chfP.fp],
        tracks: [
          { id: `trk-ldo-in-${Date.now()}`, net: vinRail, layer: 'TOP', widthMm: 0.6, points: [{ x: pcbX - 5.2, y: pcbY }, { x: pcbX - 2.5, y: pcbY }] },
          { id: `trk-ldo-out-${Date.now()}`, net: '3V3', layer: 'TOP', widthMm: 0.6, points: [{ x: pcbX + 2.5, y: pcbY }, { x: pcbX + 5.2, y: pcbY - 1.5 }] },
        ],
      };
    },
  },

  buck_tps54302_5v: {
    summary: {
      id: 'buck_tps54302_5v',
      name: 'TPS54302 12V→5V 3A 同步降压电源模块',
      category: 'POWER',
      description: 'TI TPS54302 (Vref=0.596V) + 10uH 功率电感 + 100k/13.5k 精确 5.0V 分压 + 100nF 自举电容 + 22uF 输入/输出电容。',
      requiredRails: ['12V'],
      providedRails: ['5V'],
      keyParts: [
        { role: '同步 Buck IC', part: 'TPS54302DDCR', lcscPart: 'C328561', footprint: 'SOT-23-6' },
        { role: '功率电感', part: '10uH 4A', lcscPart: 'C167220', footprint: 'IND-SMD_6.6x6.6' },
        { role: '上/下反馈电阻', part: '100k / 13.5k', lcscPart: 'C25803', footprint: 'R0603' },
      ],
      designNotes: [
        'Vout = 0.596 × (1 + 100k / 13.5k) = 5.011V，精准落在 5V ± 0.3% 内',
        '电感 L 紧靠 SW 引脚放置（< 5mm），SW 节点铜皮 >= 0.8mm，降低热环路 EMI',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail }) => {
      const vin = targetRail || '12V';
      const uDes = allocDes('U');
      const lDes = allocDes('L');
      const rTop = allocDes('R');
      const rBot = allocDes('R');
      const cBst = allocDes('C');
      const cOut = allocDes('C');

      const pins: SchematicComponent['pins'] = [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'SW', type: 'OUTPUT', net: 'BUCK_SW' },
        { number: '3', name: 'VIN', type: 'POWER_IN', net: vin },
        { number: '4', name: 'FB', type: 'INPUT', net: 'BUCK_FB' },
        { number: '5', name: 'EN', type: 'INPUT', net: vin },
        { number: '6', name: 'BOOT', type: 'IO', net: 'BUCK_BST' },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'TPS54302DDCR',
        value: 'TPS54302',
        lcscPart: 'C328561',
        footprint: 'SOT-23-6',
        category: 'POWER',
        x: schX + 50,
        y: schY,
        width: 130,
        height: 110,
        pins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'TPS54302',
        package: 'SOT-23-6',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 3.2,
        height: 3.1,
        pads: makeRectPads(pins, 3.2, 3.1),
      };

      const lPins: SchematicComponent['pins'] = [
        { number: '1', name: '1', type: 'IO', net: 'BUCK_SW' },
        { number: '2', name: '2', type: 'POWER_OUT', net: '5V' },
      ];
      const lComp: SchematicComponent = {
        id: `blk-sch-${lDes}`,
        designator: lDes,
        name: 'IND_10uH',
        value: '10uH',
        lcscPart: 'C167220',
        footprint: 'IND-SMD_6.6x6.6',
        category: 'PASSIVE',
        x: schX + 210,
        y: schY + 10,
        width: 72,
        height: 34,
        pins: lPins,
      };
      const lFp: PcbFootprint = {
        id: `blk-pcb-${lDes}`,
        designator: lDes,
        name: '10uH',
        package: 'IND-SMD_6.6x6.6',
        x: pcbX + 5.0,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 6.6,
        height: 6.6,
        pads: makeRectPads(lPins, 6.6, 6.6),
      };

      const rt = makeTwoPinPassive(rTop, 'RES_0603', '100k', 'C25803', 'R0603', '5V', 'BUCK_FB', schX + 210, schY + 60, pcbX + 2.0, pcbY + 5.0);
      const rb = makeTwoPinPassive(rBot, 'RES_0603', '13.5k', 'C22792', 'R0603', 'BUCK_FB', 'GND', schX + 210, schY + 100, pcbX + 5.0, pcbY + 5.0);
      const bst = makeTwoPinPassive(cBst, 'CAP_0603', '100nF', 'C14663', 'C0603', 'BUCK_BST', 'BUCK_SW', schX + 50, schY - 45, pcbX - 3.5, pcbY - 2.5);
      const cout = makeTwoPinPassive(cOut, 'CAP_0805', '22uF', 'C45783', 'C0805', '5V', 'GND', schX + 300, schY + 10, pcbX + 10.5, pcbY, 'POWER_IN');

      return {
        components: [uComp, lComp, rt.comp, rb.comp, bst.comp, cout.comp],
        wires: [
          { id: `w-sw-${Date.now()}`, net: 'BUCK_SW', points: [{ x: schX + 180, y: schY + 25 }, { x: schX + 210, y: schY + 25 }] },
          { id: `w-fb-${Date.now()}`, net: 'BUCK_FB', points: [{ x: schX + 180, y: schY + 75 }, { x: schX + 210, y: schY + 75 }] },
        ],
        footprints: [uFp, lFp, rt.fp, rb.fp, bst.fp, cout.fp],
        tracks: [
          { id: `trk-sw-${Date.now()}`, net: 'BUCK_SW', layer: 'TOP', widthMm: 0.9, points: [{ x: pcbX + 1.2, y: pcbY }, { x: pcbX + 3.0, y: pcbY }] },
          { id: `trk-5v-${Date.now()}`, net: '5V', layer: 'TOP', widthMm: 0.8, points: [{ x: pcbX + 7.5, y: pcbY }, { x: pcbX + 10.5, y: pcbY }] },
        ],
      };
    },
  },

  uart_ch340c: {
    summary: {
      id: 'uart_ch340c',
      name: 'CH340C USB 转串口调试下载模块',
      category: 'INTERFACE',
      description: '内置晶振免起振电容的 CH340C (SOP-16)，含 V3 引脚 100nF 退耦电容与 3V3 电源退耦、TX/RX 串阻隔离。',
      requiredRails: ['3V3', 'USB_DP', 'USB_DM'],
      providedRails: [],
      keyParts: [
        { role: 'USB-UART 桥', part: 'CH340C', lcscPart: 'C84681', footprint: 'SOP-16' },
        { role: 'V3/VCC 退耦 ×2', part: '100nF 0603', lcscPart: 'C14663', footprint: 'C0603' },
      ],
      designNotes: [
        'CH340C 3.3V 供电时，V3 引脚与 VCC 均接 3V3 并就近加 100nF 对地电容',
        'TXD 接目标 MCU RXD，RXD 接目标 MCU TXD（防止 TX-TX 对接）',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail, signalNetA, signalNetB }) => {
      const rail = targetRail || '3V3';
      const txNet = signalNetA || 'UART_TX';
      const rxNet = signalNetB || 'UART_RX';
      const uDes = allocDes('U');
      const cV3 = allocDes('C');
      const cVcc = allocDes('C');

      const pins: SchematicComponent['pins'] = [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'TXD', type: 'OUTPUT', net: rxNet },
        { number: '3', name: 'RXD', type: 'INPUT', net: txNet },
        { number: '4', name: 'V3', type: 'POWER_IN', net: rail === '3V3' ? '3V3' : 'CH340_V3' },
        { number: '5', name: 'UD+', type: 'IO', net: 'USB_DP' },
        { number: '6', name: 'UD-', type: 'IO', net: 'USB_DM' },
        { number: '16', name: 'VCC', type: 'POWER_IN', net: rail },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'CH340C',
        value: 'CH340C',
        lcscPart: 'C84681',
        footprint: 'SOP-16',
        category: 'INTERFACE',
        x: schX,
        y: schY,
        width: 135,
        height: 120,
        pins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'CH340C',
        package: 'SOP-16',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 10.2,
        height: 6.2,
        pads: makeRectPads(pins, 10.2, 6.2),
      };
      const v3Cap = makeTwoPinPassive(cV3, 'CAP_0603', '100nF', 'C14663', 'C0603', pins[3].net!, 'GND', schX + 160, schY + 10, pcbX - 6.5, pcbY - 1.5, 'POWER_IN');
      const vccCap = makeTwoPinPassive(cVcc, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX + 160, schY + 55, pcbX + 6.5, pcbY + 1.5, 'POWER_IN');

      return {
        components: [uComp, v3Cap.comp, vccCap.comp],
        wires: [],
        footprints: [uFp, v3Cap.fp, vccCap.fp],
        tracks: [
          { id: `trk-ch-vcc-${Date.now()}`, net: rail, layer: 'TOP', widthMm: 0.4, points: [{ x: pcbX + 4.2, y: pcbY + 1.5 }, { x: pcbX + 6.5, y: pcbY + 1.5 }] },
        ],
      };
    },
  },

  i2c_sensor_sht30: {
    summary: {
      id: 'i2c_sensor_sht30',
      name: 'SHT30 I2C 温湿度传感器 + 4.7kΩ 上拉模块',
      category: 'SENSOR',
      description: '高精度数字温湿度传感器 SHT30-DIS-B，集成 4.7kΩ SDA/SCL 上拉电阻与 100nF 就近去耦电容。',
      requiredRails: ['3V3'],
      providedRails: [],
      keyParts: [
        { role: '温湿度传感器', part: 'SHT30-DIS-B', lcscPart: 'C78152', footprint: 'DFN-8' },
        { role: 'I2C 上拉 ×2', part: '4.7kΩ 0603', lcscPart: 'C23162', footprint: 'R0603' },
        { role: '电源去耦', part: '100nF 0603', lcscPart: 'C14663', footprint: 'C0603' },
      ],
      designNotes: [
        '可自动对接现有 MCU 的空闲 I2C_SDA / I2C_SCL 引脚或既有 I2C 总线',
        '若主原理图 I2C 总线已有上拉，注意避免并联阻值过低（< 1.5kΩ）',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail, signalNetA, signalNetB }) => {
      const rail = targetRail || '3V3';
      const sda = signalNetA || 'I2C_SDA';
      const scl = signalNetB || 'I2C_SCL';
      const uDes = allocDes('U');
      const rSda = allocDes('R');
      const rScl = allocDes('R');
      const cDec = allocDes('C');

      const pins: SchematicComponent['pins'] = [
        { number: '1', name: 'SDA', type: 'IO', net: sda },
        { number: '4', name: 'SCL', type: 'INPUT', net: scl },
        { number: '5', name: 'VDD', type: 'POWER_IN', net: rail },
        { number: '8', name: 'VSS', type: 'GND', net: 'GND' },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'SHT30-DIS-B',
        value: 'SHT30',
        lcscPart: 'C78152',
        footprint: 'DFN-8',
        category: 'SENSOR',
        x: schX,
        y: schY,
        width: 115,
        height: 85,
        pins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'SHT30',
        package: 'DFN-8',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 3.0,
        height: 3.0,
        pads: makeRectPads(pins, 3.0, 3.0),
      };
      const r1 = makeTwoPinPassive(rSda, 'RES_0603', '4.7k', 'C23162', 'R0603', rail, sda, schX + 140, schY - 15, pcbX + 4.0, pcbY - 1.8, 'POWER_IN');
      const r2 = makeTwoPinPassive(rScl, 'RES_0603', '4.7k', 'C23162', 'R0603', rail, scl, schX + 140, schY + 25, pcbX + 4.0, pcbY + 1.8, 'POWER_IN');
      const c1 = makeTwoPinPassive(cDec, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX + 140, schY + 68, pcbX - 3.5, pcbY, 'POWER_IN');

      return {
        components: [uComp, r1.comp, r2.comp, c1.comp],
        wires: [],
        footprints: [uFp, r1.fp, r2.fp, c1.fp],
        tracks: [
          { id: `trk-sht-vdd-${Date.now()}`, net: rail, layer: 'TOP', widthMm: 0.4, points: [{ x: pcbX - 3.5, y: pcbY }, { x: pcbX, y: pcbY }] },
        ],
      };
    },
  },

  mcu_esp32_s3_core: {
    summary: {
      id: 'mcu_esp32_s3_core',
      name: 'ESP32-S3-WROOM-1 核心系统 + EN RC + 天线净空',
      category: 'MCU',
      description: 'ESP32-S3 无线模组，内置 EN 10k/1uF 上电延时 RC、10uF+100nF 退耦与自动标注 15×8mm RF 天线禁铜净空区。',
      requiredRails: ['3V3'],
      providedRails: [],
      keyParts: [
        { role: 'Wi-Fi/BLE MCU', part: 'ESP32-S3-WROOM-1', lcscPart: 'C2913200', footprint: 'ESP32-S3-WROOM-1' },
        { role: 'EN 上拉 / 延时', part: '10kΩ + 1uF', lcscPart: 'C25804', footprint: 'R0603' },
        { role: '电源退耦', part: '10uF + 100nF', lcscPart: 'C15850', footprint: 'C0603' },
      ],
      designNotes: [
        '模组天线区域自动附加 TOP/BOTTOM 全层 Keepout 净空区，禁止铺铜与走线',
        'EN 引脚禁止悬空，必须接 10kΩ 上拉与 >= 100nF 对地延时电容',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail }) => {
      const rail = targetRail || '3V3';
      const uDes = allocDes('U');
      const rEn = allocDes('R');
      const cEn = allocDes('C');
      const cBulk = allocDes('C');
      const cHf = allocDes('C');

      const pins: SchematicComponent['pins'] = [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: '3V3', type: 'POWER_IN', net: rail },
        { number: '3', name: 'EN', type: 'INPUT', net: 'ESP_EN' },
        { number: '13', name: 'GPIO19_DM', type: 'IO', net: 'USB_DM' },
        { number: '14', name: 'GPIO20_DP', type: 'IO', net: 'USB_DP' },
        { number: '36', name: 'TXD0', type: 'OUTPUT', net: 'UART_TX' },
        { number: '37', name: 'RXD0', type: 'INPUT', net: 'UART_RX' },
        { number: '8', name: 'GPIO8_SDA', type: 'IO', net: 'I2C_SDA' },
        { number: '9', name: 'GPIO9_SCL', type: 'IO', net: 'I2C_SCL' },
        { number: '4', name: 'GPIO4_IO', type: 'IO', net: undefined },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'ESP32-S3-WROOM-1',
        value: 'ESP32-S3-WROOM-1',
        lcscPart: 'C2913200',
        footprint: 'ESP32-S3-WROOM-1',
        category: 'MCU',
        x: schX,
        y: schY,
        width: 155,
        height: 168,
        pins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'ESP32-S3-WROOM-1',
        package: 'ESP32-S3-WROOM-1',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 18,
        height: 25.5,
        pads: makeRectPads(pins, 18, 25.5),
        keepoutZones: [
          {
            label: 'RF PCB 天线净空区',
            relX: 0,
            relY: -10.5,
            width: 18,
            height: 7.5,
            restrictedLayers: ['ALL'],
          },
        ],
      };

      const ren = makeTwoPinPassive(rEn, 'RES_0603', '10k', 'C25804', 'R0603', rail, 'ESP_EN', schX + 185, schY - 10, pcbX - 11.5, pcbY - 2.0, 'POWER_IN');
      const cen = makeTwoPinPassive(cEn, 'CAP_0603', '1uF', 'C15849', 'C0603', 'ESP_EN', 'GND', schX + 185, schY + 32, pcbX - 11.5, pcbY + 2.0);
      const cb = makeTwoPinPassive(cBulk, 'CAP_0805', '10uF', 'C15850', 'C0805', rail, 'GND', schX + 185, schY + 74, pcbX - 11.5, pcbY + 6.0, 'POWER_IN');
      const chf = makeTwoPinPassive(cHf, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX + 185, schY + 114, pcbX - 11.5, pcbY + 9.5, 'POWER_IN');

      return {
        components: [uComp, ren.comp, cen.comp, cb.comp, chf.comp],
        wires: [],
        footprints: [uFp, ren.fp, cen.fp, cb.fp, chf.fp],
        tracks: [
          // 原 trk-esp-3v3 两端悬空（起点是退耦电容封装中心、终点未落在模组 3V3 焊盘上），
          // 会触发 DFM-DEAD-01 并有短路风险；块内不再预置该悬空线，交由自动布线/人工布线连接。
        ],
      };
    },
  },

  ws2812b_led: {
    summary: {
      id: 'ws2812b_led',
      name: 'WS2812B 指示灯 + 330Ω 限流与退耦模块',
      category: 'INDICATOR',
      description: '单线寻址 RGB LED WS2812B-5050，配 330Ω DIN 阻尼限流电阻与 100nF 电源退耦电容。',
      requiredRails: ['5V'],
      providedRails: [],
      keyParts: [
        { role: 'RGB LED', part: 'WS2812B', lcscPart: 'C114586', footprint: 'LED-SMD_5050' },
        { role: 'DIN 限流', part: '330Ω 0603', lcscPart: 'C23138', footprint: 'R0603' },
        { role: 'VDD 退耦', part: '100nF 0603', lcscPart: 'C14663', footprint: 'C0603' },
      ],
      designNotes: [
        'DIN 串联 330Ω 电阻抑制反射振铃并保护第一颗灯珠数据脚',
        '每颗 WS2812B 旁路放置一颗 100nF 陶瓷电容',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail, signalNetA }) => {
      const rail = targetRail || '5V';
      const dinNet = signalNetA || 'LED_DATA';
      const dDes = allocDes('D');
      const rDes = allocDes('R');
      const cDes = allocDes('C');

      const pins: SchematicComponent['pins'] = [
        { number: '1', name: 'VDD', type: 'POWER_IN', net: rail },
        { number: '2', name: 'DOUT', type: 'OUTPUT', net: 'NC_LED_DOUT' },
        { number: '3', name: 'VSS', type: 'GND', net: 'GND' },
        { number: '4', name: 'DIN', type: 'INPUT', net: 'LED_DIN_R' },
      ];
      const dComp: SchematicComponent = {
        id: `blk-sch-${dDes}`,
        designator: dDes,
        name: 'WS2812B',
        value: 'WS2812B',
        lcscPart: 'C114586',
        footprint: 'LED-SMD_5050',
        category: 'INTERFACE',
        x: schX + 90,
        y: schY,
        width: 110,
        height: 85,
        pins,
      };
      const dFp: PcbFootprint = {
        id: `blk-pcb-${dDes}`,
        designator: dDes,
        name: 'WS2812B',
        package: 'LED-SMD_5050',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 5.2,
        height: 5.2,
        pads: makeRectPads(pins, 5.2, 5.2),
      };
      const r = makeTwoPinPassive(rDes, 'RES_0603', '330', 'C23138', 'R0603', dinNet, 'LED_DIN_R', schX, schY + 25, pcbX - 4.5, pcbY);
      const c = makeTwoPinPassive(cDes, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX + 225, schY + 10, pcbX + 4.5, pcbY, 'POWER_IN');

      return {
        components: [dComp, r.comp, c.comp],
        wires: [],
        footprints: [dFp, r.fp, c.fp],
        tracks: [
          { id: `trk-led-din-${Date.now()}`, net: 'LED_DIN_R', layer: 'TOP', widthMm: 0.25, points: [{ x: pcbX - 4.5, y: pcbY }, { x: pcbX - 2.0, y: pcbY }] },
        ],
      };
    },
  },
};

export function listCircuitBlocks(): CircuitBlockSummary[] {
  return Object.values(CIRCUIT_BLOCKS).map((b) => b.summary);
}

export function instantiateCircuitBlock(opts: CircuitBlockInstantiateOptions): {
  drawing: DesignDrawingAction;
  summary: CircuitBlockSummary;
  attachedToExistingRails: string[];
} {
  const def = CIRCUIT_BLOCKS[opts.blockId];
  if (!def) {
    throw new Error(
      `未知电路模块 ID: ${opts.blockId}。可用模块: ${Object.keys(CIRCUIT_BLOCKS).join(', ')}`
    );
  }

  const existingComps = opts.project?.schematic.components ?? [];
  const prefixCounter: Record<string, number> = {};
  for (const prefix of ['U', 'R', 'C', 'L', 'D', 'J', 'Y']) {
    let maxN = 0;
    const rx = new RegExp(`^${prefix}(\\d+)`, 'i');
    for (const c of existingComps) {
      const m = c.designator.match(rx);
      if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
    }
    prefixCounter[prefix] = maxN;
  }

  const allocDes = (prefix: string) => {
    prefixCounter[prefix] = (prefixCounter[prefix] ?? 0) + 1;
    return `${prefix}${prefixCounter[prefix]}`;
  };

  const topology = opts.project ? analyzeCircuitTopology(opts.project) : null;
  const mode: 'new_project' | 'append' =
    opts.mode ?? (opts.project ? 'append' : 'new_project');

  const schX = 65 + (existingComps.length % 3) * 180;
  const schY = 60 + Math.floor(existingComps.length / 3) * 145;
  const pcbX = opts.anchorX ?? topology?.suggestedFreePcbSlot.x ?? 22;
  const pcbY = opts.anchorY ?? topology?.suggestedFreePcbSlot.y ?? 20;

  const pickedRail =
    opts.targetRail ||
    def.summary.requiredRails.find((r) =>
      topology?.powerRails.some((pr) => pr.net.toUpperCase() === r.toUpperCase())
    ) ||
    topology?.powerRails[0]?.net ||
    def.summary.requiredRails[0] ||
    '3V3';

  const built = def.build({
    prefixIdx: prefixCounter,
    allocDes,
    schX,
    schY,
    pcbX,
    pcbY,
    targetRail: pickedRail,
    signalNetA: opts.signalNetA || '',
    signalNetB: opts.signalNetB || '',
  });

  const boardW = Math.max(opts.project?.board.widthMm ?? 64, pcbX + 18);
  const boardH = Math.max(opts.project?.board.heightMm ?? 48, pcbY + 18);

  const scriptSnippet = LcedaScripts.drawSchematicComplete({
    components: built.components.map((c) => ({
      designator: c.designator,
      name: c.name,
      value: c.value,
      footprint: c.footprint,
      lcscPart: c.lcscPart,
      x: c.x,
      y: c.y,
      pins: c.pins.map((p) => ({ number: p.number, name: p.name, type: p.type, net: p.net })),
    })),
  });
  const lcscMap = new Map(built.components.map((c) => [c.designator.toUpperCase(), c.lcscPart]));
  const pcbScriptSnippet = LcedaScripts.drawPcbComplete({
    boardWidthMm: Number(boardW.toFixed(1)),
    boardHeightMm: Number(boardH.toFixed(1)),
    outline: [
      { x: 0, y: 0 },
      { x: Number(boardW.toFixed(1)), y: 0 },
      { x: Number(boardW.toFixed(1)), y: Number(boardH.toFixed(1)) },
      { x: 0, y: Number(boardH.toFixed(1)) },
    ],
    footprints: built.footprints.map((fp) => ({
      designator: fp.designator,
      name: fp.name,
      package: fp.package,
      lcscPart: lcscMap.get(fp.designator.toUpperCase()),
      x: fp.x,
      y: fp.y,
      rotation: fp.rotation,
    })),
    tracks: built.tracks.map((t) => ({
      net: t.net,
      layer: t.layer,
      widthMm: t.widthMm,
      points: t.points,
    })),
    vias: [],
    syncFromSch: true,
  });

  let pourY = 0.5;
  let pourBottom = boardH - 0.5;
  for (const fp of built.footprints) {
    for (const ko of fp.keepoutZones ?? []) {
      if (!ko.restrictedLayers.includes('ALL') && !ko.restrictedLayers.includes('BOTTOM')) continue;
      const koTop = fp.y + ko.relY - ko.height / 2;
      const koBottom = fp.y + ko.relY + ko.height / 2;
      if (koBottom < boardH * 0.6) {
        pourY = Math.max(pourY, koBottom + 0.5);
      } else {
        pourBottom = Math.min(pourBottom, koTop - 0.5);
      }
    }
  }
  const defaultZones =
    mode === 'new_project' && pourBottom - pourY >= 4
      ? [
          {
            id: `blk-gnd-${Date.now()}`,
            net: 'GND',
            layer: 'BOTTOM' as const,
            x: 0.5,
            y: Number(pourY.toFixed(1)),
            width: Number((boardW - 1).toFixed(1)),
            height: Number((pourBottom - pourY).toFixed(1)),
          },
        ]
      : [];

  const drawing: DesignDrawingAction = {
    id: `draw-blk-${opts.blockId}-${Date.now()}`,
    label: `实例化预验证模块: ${def.summary.name}`,
    mode,
    projectName: mode === 'new_project' ? def.summary.name : undefined,
    description: `${def.summary.description}（目标供电轨: ${pickedRail}）`,
    evidenceRefs: [
      {
        sourceType: 'audit_rule',
        sourceId: `block:${opts.blockId}`,
        label: `预验证电路模块 ${def.summary.name}`,
      },
      ...(topology
        ? [
            {
              sourceType: 'schematic_net' as const,
              sourceId: pickedRail,
              label: `挂载至现有电源轨 ${pickedRail}`,
            },
          ]
        : []),
    ],
    board: {
      widthMm: Number(boardW.toFixed(1)),
      heightMm: Number(boardH.toFixed(1)),
      layers: opts.project?.board.layers ?? 2,
    },
    schematicComponents: built.components,
    schematicWires: built.wires,
    pcbFootprints: built.footprints,
    pcbTracks: built.tracks,
    pcbVias: [],
    pcbZones: defaultZones,
    cliScript: formatInvokeCommand(scriptSnippet),
    pcbCliScript: formatInvokeCommand(pcbScriptSnippet),
  };

  return {
    drawing,
    summary: def.summary,
    attachedToExistingRails: topology ? topology.powerRails.map((r) => r.net) : [],
  };
}
