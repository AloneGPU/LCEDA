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
  lcscPart: string | undefined,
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
      description: 'TPS54302 降压草稿。EN 悬空使能，输入输出各 22µF。需确认电感饱和电流、电容有效容量与耐压、反馈精度和散热。',
      requiredRails: ['12V'],
      providedRails: ['5V'],
      keyParts: [
        { role: '同步 Buck IC', part: 'TPS54302DDCR', lcscPart: 'C311983', footprint: 'SOT-23-6' },
        { role: '反馈上臂电阻', part: '100k', lcscPart: 'C25803', footprint: 'R0603' },
      ],
      designNotes: [
        '反馈标称输出约 5.01V，需计入基准电压和分压电阻公差。EN 绝对最大值 7V，严禁直连 12V。依据 TI TPS54302 数据手册表 4-1、5.1 节。',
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
      const cInput = allocDes('C');
      const cOut = allocDes('C');

      const pins: SchematicComponent['pins'] = [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'SW', type: 'OUTPUT', net: 'BUCK_SW' },
        { number: '3', name: 'VIN', type: 'POWER_IN', net: vin },
        { number: '4', name: 'FB', type: 'INPUT', net: 'BUCK_FB' },
        // TI SLVSDG6C Table 4-1: float EN to enable. Never tie it to VIN.
        { number: '5', name: 'EN', type: 'INPUT' },
        { number: '6', name: 'BOOT', type: 'IO', net: 'BUCK_BST' },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'TPS54302DDCR',
        value: 'TPS54302',
        lcscPart: 'C311983',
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
      const rb = makeTwoPinPassive(rBot, 'RES_0603', '13.5k', undefined, 'R0603', 'BUCK_FB', 'GND', schX + 210, schY + 100, pcbX + 5.0, pcbY + 5.0);
      const bst = makeTwoPinPassive(cBst, 'CAP_0603', '100nF', 'C14663', 'C0603', 'BUCK_BST', 'BUCK_SW', schX + 50, schY - 45, pcbX - 3.5, pcbY - 2.5);
      const cin = makeTwoPinPassive(cInput, 'CAP_1210', '22uF 35V', undefined, 'C1210', vin, 'GND', schX - 40, schY, pcbX - 5.5, pcbY + 1.5);
      const cout = makeTwoPinPassive(cOut, 'CAP_0805', '22uF', undefined, 'C0805', '5V', 'GND', schX + 300, schY + 10, pcbX + 10.5, pcbY, 'POWER_IN');

      return {
        components: [uComp, lComp, rt.comp, rb.comp, bst.comp, cin.comp, cout.comp],
        wires: [
          { id: `w-sw-${Date.now()}`, net: 'BUCK_SW', points: [{ x: schX + 180, y: schY + 25 }, { x: schX + 210, y: schY + 25 }] },
          { id: `w-fb-${Date.now()}`, net: 'BUCK_FB', points: [{ x: schX + 180, y: schY + 75 }, { x: schX + 210, y: schY + 75 }] },
        ],
        footprints: [uFp, lFp, rt.fp, rb.fp, bst.fp, cin.fp, cout.fp],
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

      const padAbs = (fp: PcbFootprint, pinNum: string) => {
        const p = fp.pads.find((pd) => pd.number === pinNum) ?? fp.pads[0];
        return { x: Number((fp.x + (p?.x ?? 0)).toFixed(2)), y: Number((fp.y + (p?.y ?? 0)).toFixed(2)) };
      };
      const u3v3 = padAbs(uFp, '2');
      const uEn = padAbs(uFp, '3');
      const rEnP1 = padAbs(ren.fp, '1');
      const rEnP2 = padAbs(ren.fp, '2');
      const cEnP1 = padAbs(cen.fp, '1');
      const cbP1 = padAbs(cb.fp, '1');
      const chfP1 = padAbs(chf.fp, '1');

      return {
        components: [uComp, ren.comp, cen.comp, cb.comp, chf.comp],
        wires: [],
        footprints: [uFp, ren.fp, cen.fp, cb.fp, chf.fp],
        tracks: [
          // 精确焊盘到焊盘走线，严格避开顶部 RF 天线禁铜区 (relY=-10.5, h=7.5)
          {
            id: `trk-esp-3v3-main-${Date.now()}`,
            net: rail,
            layer: 'TOP',
            widthMm: 0.5,
            points: [
              chfP1,
              { x: chfP1.x, y: cbP1.y },
              cbP1,
              { x: u3v3.x - 1.8, y: cbP1.y },
              { x: u3v3.x - 1.8, y: u3v3.y },
              u3v3,
            ],
          },
          {
            id: `trk-esp-3v3-enpu-${Date.now()}`,
            net: rail,
            layer: 'TOP',
            widthMm: 0.4,
            points: [rEnP1, { x: rEnP1.x, y: cbP1.y }, cbP1],
          },
          {
            id: `trk-esp-en-${Date.now()}`,
            net: 'ESP_EN',
            layer: 'BOTTOM',
            widthMm: 0.25,
            points: [rEnP2, { x: rEnP2.x, y: cEnP1.y }, cEnP1, { x: uEn.x - 1.2, y: cEnP1.y }, { x: uEn.x - 1.2, y: uEn.y }, uEn],
          },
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

  stm32f103_min: {
    summary: {
      id: 'stm32f103_min',
      name: 'STM32F103C8T6 最小系统核心（8MHz + SWD + 去耦）',
      category: 'MCU',
      description: 'ARM Cortex-M3 STM32F103C8T6 (LQFP-48)，含 8MHz 晶振与 22pF 负载电容、BOOT0 10k 下拉、NRST RC 复位、SWD 1x4P 调试口与多组 100nF/4.7uF 退耦。',
      requiredRails: ['3V3'],
      providedRails: [],
      keyParts: [
        { role: '主控 MCU', part: 'STM32F103C8T6', lcscPart: 'C8734', footprint: 'LQFP-48' },
        { role: '8MHz 晶振', part: 'X32258MSB4SI', lcscPart: 'C115962', footprint: 'CRYSTAL-SMD_3225' },
        { role: 'SWD 调试口', part: '1x4P 2.54mm', lcscPart: 'C5116483', footprint: 'HDR-TH_4P-P2.54-V-M-1' },
      ],
      designNotes: [
        '8MHz 晶振接 PD0/PD1 并紧贴 MCU 摆放，禁止接 PC14/PC15',
        'BOOT0 接 10k 下拉至 GND，NRST 接 10k 上拉 + 100nF 复位滤波',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail }) => {
      const rail = targetRail || '3V3';
      const uDes = allocDes('U');
      const yDes = allocDes('Y');
      const cOsc1 = allocDes('C');
      const cOsc2 = allocDes('C');
      const cDec1 = allocDes('C');
      const cBulk = allocDes('C');
      const cNrst = allocDes('C');
      const rBoot = allocDes('R');
      const rNrst = allocDes('R');
      const jSwd = allocDes('J');

      const mcuPins: SchematicComponent['pins'] = [
        { number: '1', name: 'VBAT', type: 'POWER_IN', net: rail },
        { number: '5', name: 'PD0-OSC_IN', type: 'INPUT', net: 'OSC_IN' },
        { number: '6', name: 'PD1-OSC_OUT', type: 'OUTPUT', net: 'OSC_OUT' },
        { number: '7', name: 'NRST', type: 'INPUT', net: 'MCU_NRST' },
        { number: '8', name: 'VSSA', type: 'GND', net: 'GND' },
        { number: '9', name: 'VDDA', type: 'POWER_IN', net: rail },
        { number: '23', name: 'VSS_1', type: 'GND', net: 'GND' },
        { number: '24', name: 'VDD_1', type: 'POWER_IN', net: rail },
        { number: '34', name: 'PA13_SWDIO', type: 'IO', net: 'SWDIO' },
        { number: '37', name: 'PA14_SWCLK', type: 'IO', net: 'SWCLK' },
        { number: '44', name: 'BOOT0', type: 'INPUT', net: 'MCU_BOOT0' },
        { number: '48', name: 'VDD_3', type: 'POWER_IN', net: rail },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'STM32F103C8T6',
        value: 'STM32F103C8T6',
        lcscPart: 'C8734',
        footprint: 'LQFP-48',
        category: 'MCU',
        x: schX,
        y: schY,
        width: 155,
        height: 170,
        pins: mcuPins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'STM32F103C8T6',
        package: 'LQFP-48',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 9.0,
        height: 9.0,
        pads: makeRectPads(mcuPins, 9.0, 9.0),
      };
      const xtalPins: SchematicComponent['pins'] = [
        { number: '1', name: 'X1', type: 'IO', net: 'OSC_IN' },
        { number: '2', name: 'GND', type: 'GND', net: 'GND' },
        { number: '3', name: 'X2', type: 'IO', net: 'OSC_OUT' },
        { number: '4', name: 'GND', type: 'GND', net: 'GND' },
      ];
      const yComp: SchematicComponent = {
        id: `blk-sch-${yDes}`,
        designator: yDes,
        name: '8MHz_XTAL',
        value: '8MHz',
        lcscPart: 'C115962',
        footprint: 'CRYSTAL-SMD_3225',
        category: 'CRYSTAL',
        x: schX - 110,
        y: schY + 20,
        width: 82,
        height: 60,
        pins: xtalPins,
      };
      const yFp: PcbFootprint = {
        id: `blk-pcb-${yDes}`,
        designator: yDes,
        name: '8MHz',
        package: 'CRYSTAL-SMD_3225',
        x: pcbX - 7.5,
        y: pcbY - 1.5,
        rotation: 0,
        layer: 'TOP',
        width: 3.4,
        height: 2.7,
        pads: makeRectPads(xtalPins, 3.4, 2.7),
      };
      const swdPins: SchematicComponent['pins'] = [
        { number: '1', name: '3V3', type: 'POWER_IN', net: rail },
        { number: '2', name: 'SWDIO', type: 'IO', net: 'SWDIO' },
        { number: '3', name: 'SWCLK', type: 'IO', net: 'SWCLK' },
        { number: '4', name: 'GND', type: 'GND', net: 'GND' },
      ];
      const jComp: SchematicComponent = {
        id: `blk-sch-${jSwd}`,
        designator: jSwd,
        name: 'SWD_HDR_4P',
        value: '1x4P',
        lcscPart: 'C5116483',
        footprint: 'HDR-TH_4P-P2.54-V-M-1',
        category: 'CONNECTOR',
        x: schX + 195,
        y: schY + 80,
        width: 96,
        height: 74,
        pins: swdPins,
      };
      const jFp: PcbFootprint = {
        id: `blk-pcb-${jSwd}`,
        designator: jSwd,
        name: 'SWD_4P',
        package: 'HDR-TH_4P-P2.54-V-M-1',
        x: pcbX + 10.5,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 3.0,
        height: 10.5,
        pads: makeRectPads(swdPins, 3.0, 10.5),
      };
      const co1 = makeTwoPinPassive(cOsc1, 'CAP_0603', '22pF', 'C1653', 'C0603', 'OSC_IN', 'GND', schX - 110, schY + 95, pcbX - 7.5, pcbY + 3.0);
      const co2 = makeTwoPinPassive(cOsc2, 'CAP_0603', '22pF', 'C1653', 'C0603', 'OSC_OUT', 'GND', schX - 35, schY + 95, pcbX - 7.5, pcbY - 6.0);
      const cd1 = makeTwoPinPassive(cDec1, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX + 195, schY - 15, pcbX, pcbY - 7.0, 'POWER_IN');
      const cbk = makeTwoPinPassive(cBulk, 'CAP_0603', '4.7uF', 'C19666', 'C0603', rail, 'GND', schX + 195, schY + 25, pcbX + 4.5, pcbY - 7.0, 'POWER_IN');
      const rbt = makeTwoPinPassive(rBoot, 'RES_0603', '10k', 'C25804', 'R0603', 'MCU_BOOT0', 'GND', schX + 195, schY + 150, pcbX, pcbY + 7.2);
      const rnr = makeTwoPinPassive(rNrst, 'RES_0603', '10k', 'C25804', 'R0603', rail, 'MCU_NRST', schX - 35, schY - 25, pcbX - 4.2, pcbY + 7.2, 'POWER_IN');
      const cnr = makeTwoPinPassive(cNrst, 'CAP_0603', '100nF', 'C14663', 'C0603', 'MCU_NRST', 'GND', schX - 110, schY - 25, pcbX + 4.2, pcbY + 7.2);

      return {
        components: [uComp, yComp, jComp, co1.comp, co2.comp, cd1.comp, cbk.comp, rbt.comp, rnr.comp, cnr.comp],
        wires: [],
        footprints: [uFp, yFp, jFp, co1.fp, co2.fp, cd1.fp, cbk.fp, rbt.fp, rnr.fp, cnr.fp],
        tracks: [],
      };
    },
  },

  rs485_industrial: {
    summary: {
      id: 'rs485_industrial',
      name: '工业级 RS485 收发器 + SM712 浪涌 TVS + 120Ω 终端',
      category: 'INTERFACE',
      description: '3.3V RS485 收发芯片 SIT3485EESA (C2899194)，前置 SM712-02HTG 专用双路 TVS 浪涌防护、120Ω 差分终端电阻与 KF128 3P 5.08mm 接线端子。',
      requiredRails: ['3V3'],
      providedRails: [],
      keyParts: [
        { role: 'RS485 收发器', part: 'SIT3485EESA', lcscPart: 'C2899194', footprint: 'SOIC-8' },
        { role: 'RS485 双路 TVS', part: 'SM712-02HTG', lcscPart: 'C113367', footprint: 'SOT-23-3' },
        { role: '120Ω 终端电阻', part: '120Ω 1% 0603', lcscPart: 'C22787', footprint: 'R0603' },
        { role: '3P 接线端子', part: 'KF128 3P 5.08mm', lcscPart: 'C8465', footprint: 'CONN-TH_3P-P5.08' },
      ],
      designNotes: [
        '保护路径严格遵循：端子 → SM712 TVS → 120Ω 终端 → SIT3485EESA',
        'A/B 差分总线保持等长紧耦合走线，终端电阻靠近总线入口',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail, signalNetA, signalNetB }) => {
      const rail = targetRail || '3V3';
      const txNet = signalNetA || 'RS485_TX';
      const rxNet = signalNetB || 'RS485_RX';
      const uDes = allocDes('U');
      const dTvs = allocDes('D');
      const rTerm = allocDes('R');
      const cDec = allocDes('C');
      const jTerm = allocDes('J');

      const uPins: SchematicComponent['pins'] = [
        { number: '1', name: 'RO', type: 'OUTPUT', net: rxNet },
        { number: '2', name: 'RE#', type: 'INPUT', net: 'RS485_DE' },
        { number: '3', name: 'DE', type: 'INPUT', net: 'RS485_DE' },
        { number: '4', name: 'DI', type: 'INPUT', net: txNet },
        { number: '5', name: 'GND', type: 'GND', net: 'GND' },
        { number: '6', name: 'A', type: 'IO', net: 'RS485_A' },
        { number: '7', name: 'B', type: 'IO', net: 'RS485_B' },
        { number: '8', name: 'VCC', type: 'POWER_IN', net: rail },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'SIT3485EESA',
        value: 'SIT3485EESA',
        lcscPart: 'C2899194',
        footprint: 'SOIC-8',
        category: 'INTERFACE',
        x: schX,
        y: schY,
        width: 125,
        height: 110,
        pins: uPins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'SIT3485EESA',
        package: 'SOIC-8',
        x: pcbX - 5.0,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 6.0,
        height: 5.0,
        pads: makeRectPads(uPins, 6.0, 5.0),
      };
      const tvsPins: SchematicComponent['pins'] = [
        { number: '1', name: 'A', type: 'IO', net: 'RS485_A' },
        { number: '2', name: 'B', type: 'IO', net: 'RS485_B' },
        { number: '3', name: 'GND', type: 'GND', net: 'GND' },
      ];
      const dComp: SchematicComponent = {
        id: `blk-sch-${dTvs}`,
        designator: dTvs,
        name: 'SM712-02HTG',
        value: 'SM712',
        lcscPart: 'C113367',
        footprint: 'SOT-23-3',
        category: 'INTERFACE',
        x: schX + 160,
        y: schY + 10,
        width: 90,
        height: 68,
        pins: tvsPins,
      };
      const dFp: PcbFootprint = {
        id: `blk-pcb-${dTvs}`,
        designator: dTvs,
        name: 'SM712',
        package: 'SOT-23-3',
        x: pcbX + 3.0,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 3.0,
        height: 2.6,
        pads: makeRectPads(tvsPins, 3.0, 2.6),
      };
      const jPins: SchematicComponent['pins'] = [
        { number: '1', name: 'A', type: 'IO', net: 'RS485_A' },
        { number: '2', name: 'B', type: 'IO', net: 'RS485_B' },
        { number: '3', name: 'GND', type: 'GND', net: 'GND' },
      ];
      const jComp: SchematicComponent = {
        id: `blk-sch-${jTerm}`,
        designator: jTerm,
        name: 'KF128-3P',
        value: 'RS485_CONN',
        lcscPart: 'C8465',
        footprint: 'CONN-TH_3P-P5.08',
        category: 'CONNECTOR',
        x: schX + 280,
        y: schY + 10,
        width: 95,
        height: 75,
        pins: jPins,
      };
      const jFp: PcbFootprint = {
        id: `blk-pcb-${jTerm}`,
        designator: jTerm,
        name: 'KF128-3P',
        package: 'CONN-TH_3P-P5.08',
        x: pcbX + 12.0,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 7.5,
        height: 15.2,
        pads: makeRectPads(jPins, 7.5, 15.2),
      };
      const r120 = makeTwoPinPassive(rTerm, 'RES_0603', '120', 'C22787', 'R0603', 'RS485_A', 'RS485_B', schX + 160, schY + 95, pcbX + 3.0, pcbY + 4.5);
      const c1 = makeTwoPinPassive(cDec, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX, schY + 130, pcbX - 5.0, pcbY - 5.0, 'POWER_IN');

      return {
        components: [uComp, dComp, jComp, r120.comp, c1.comp],
        wires: [],
        footprints: [uFp, dFp, jFp, r120.fp, c1.fp],
        tracks: [],
      };
    },
  },

  can_tja1050: {
    summary: {
      id: 'can_tja1050',
      name: 'CAN 总线收发模块（TJA1050T + 120Ω 终端）',
      category: 'INTERFACE',
      description: '高速 CAN 收发器 NXP TJA1050T (C6952, SOP-8)，集成 120Ω 差分终端匹配电阻、100nF 电源退耦与 3P 总线接口端子。',
      requiredRails: ['5V'],
      providedRails: [],
      keyParts: [
        { role: 'CAN 收发器', part: 'TJA1050T', lcscPart: 'C6952', footprint: 'SOP-8' },
        { role: '120Ω 终端电阻', part: '120Ω 1% 0603', lcscPart: 'C22787', footprint: 'R0603' },
        { role: 'VCC 退耦', part: '100nF 0603', lcscPart: 'C14663', footprint: 'C0603' },
      ],
      designNotes: [
        'TJA1050T 需要 5V 供电（VCC=5V），CANH/CANL 差分线宽等距平行且 120Ω 终端靠近总线接口',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail, signalNetA, signalNetB }) => {
      const rail = targetRail || '5V';
      const txNet = signalNetA || 'CAN_TX';
      const rxNet = signalNetB || 'CAN_RX';
      const uDes = allocDes('U');
      const rTerm = allocDes('R');
      const cDec = allocDes('C');
      const jConn = allocDes('J');

      const uPins: SchematicComponent['pins'] = [
        { number: '1', name: 'TXD', type: 'INPUT', net: txNet },
        { number: '2', name: 'GND', type: 'GND', net: 'GND' },
        { number: '3', name: 'VCC', type: 'POWER_IN', net: rail },
        { number: '4', name: 'RXD', type: 'OUTPUT', net: rxNet },
        { number: '6', name: 'CANL', type: 'IO', net: 'CANL' },
        { number: '7', name: 'CANH', type: 'IO', net: 'CANH' },
        { number: '8', name: 'S', type: 'INPUT', net: 'GND' },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'TJA1050T',
        value: 'TJA1050T',
        lcscPart: 'C6952',
        footprint: 'SOP-8',
        category: 'INTERFACE',
        x: schX,
        y: schY,
        width: 120,
        height: 105,
        pins: uPins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'TJA1050T',
        package: 'SOP-8',
        x: pcbX - 4.0,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 6.0,
        height: 5.0,
        pads: makeRectPads(uPins, 6.0, 5.0),
      };
      const jPins: SchematicComponent['pins'] = [
        { number: '1', name: 'CANH', type: 'IO', net: 'CANH' },
        { number: '2', name: 'CANL', type: 'IO', net: 'CANL' },
        { number: '3', name: 'GND', type: 'GND', net: 'GND' },
      ];
      const jComp: SchematicComponent = {
        id: `blk-sch-${jConn}`,
        designator: jConn,
        name: 'KF128-3P',
        value: 'CAN_BUS',
        lcscPart: 'C8465',
        footprint: 'CONN-TH_3P-P5.08',
        category: 'CONNECTOR',
        x: schX + 200,
        y: schY + 10,
        width: 95,
        height: 75,
        pins: jPins,
      };
      const jFp: PcbFootprint = {
        id: `blk-pcb-${jConn}`,
        designator: jConn,
        name: 'KF128-3P',
        package: 'CONN-TH_3P-P5.08',
        x: pcbX + 9.0,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 7.5,
        height: 15.2,
        pads: makeRectPads(jPins, 7.5, 15.2),
      };
      const r120 = makeTwoPinPassive(rTerm, 'RES_0603', '120', 'C22787', 'R0603', 'CANH', 'CANL', schX + 135, schY + 95, pcbX + 2.5, pcbY + 4.0);
      const c1 = makeTwoPinPassive(cDec, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX, schY + 125, pcbX - 4.0, pcbY - 4.8, 'POWER_IN');

      return {
        components: [uComp, jComp, r120.comp, c1.comp],
        wires: [],
        footprints: [uFp, jFp, r120.fp, c1.fp],
        tracks: [],
      };
    },
  },

  power_24v_protection: {
    summary: {
      id: 'power_24v_protection',
      name: '24V 工业电源入口防护（SMBJ24CA TVS + SS34 防反接）',
      category: 'POWER',
      description: '工业 24V 直流输入前端保护模块：KF128 接线端子 → SMBJ24CA 双向浪涌 TVS (C221657) → SS34 3A/40V 肖特基防反接二极管 (C8678) → 10uF/100nF 滤波。',
      requiredRails: ['VIN_24V_RAW'],
      providedRails: ['VIN_24V'],
      keyParts: [
        { role: '24V 双向 TVS', part: 'SMBJ24CA', lcscPart: 'C221657', footprint: 'SMB' },
        { role: '防反接肖特基', part: 'SS34 3A/40V', lcscPart: 'C8678', footprint: 'SMA' },
        { role: '电源滤波', part: '10uF 35V + 100nF', lcscPart: 'C15850', footprint: 'C0805' },
      ],
      designNotes: [
        'SMBJ24CA 必须紧贴电源入口端子，先浪涌钳位再经 SS34 防反接后送入下游 Buck',
        '24V 输入走线宽度建议 >= 0.8mm，与低压信号保持足够间距',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY }) => {
      const jIn = allocDes('J');
      const dTvs = allocDes('D');
      const dRev = allocDes('D');
      const cBulk = allocDes('C');
      const cHf = allocDes('C');

      const jPins: SchematicComponent['pins'] = [
        { number: '1', name: '24V_IN', type: 'POWER_OUT', net: 'VIN_24V_RAW' },
        { number: '2', name: 'GND', type: 'GND', net: 'GND' },
        { number: '3', name: 'PE', type: 'GND', net: 'GND' },
      ];
      const jComp: SchematicComponent = {
        id: `blk-sch-${jIn}`,
        designator: jIn,
        name: 'KF128-3P',
        value: '24V_IN',
        lcscPart: 'C8465',
        footprint: 'CONN-TH_3P-P5.08',
        category: 'CONNECTOR',
        x: schX,
        y: schY,
        width: 95,
        height: 75,
        pins: jPins,
      };
      const jFp: PcbFootprint = {
        id: `blk-pcb-${jIn}`,
        designator: jIn,
        name: 'KF128-3P',
        package: 'CONN-TH_3P-P5.08',
        x: pcbX - 9.0,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 7.5,
        height: 15.2,
        pads: makeRectPads(jPins, 7.5, 15.2),
      };
      const tvs = makeTwoPinPassive(dTvs, 'SMBJ24CA', 'SMBJ24CA', 'C221657', 'SMB', 'VIN_24V_RAW', 'GND', schX + 125, schY + 10, pcbX - 1.5, pcbY - 3.0, 'POWER_IN');
      const rev = makeTwoPinPassive(dRev, 'SS34', 'SS34', 'C8678', 'SMA', 'VIN_24V_RAW', 'VIN_24V', schX + 215, schY + 10, pcbX + 4.5, pcbY - 3.0, 'POWER_IN');
      const cb = makeTwoPinPassive(cBulk, 'CAP_0805', '10uF 35V', undefined, 'C0805', 'VIN_24V', 'GND', schX + 295, schY + 10, pcbX + 4.5, pcbY + 3.5, 'POWER_IN');
      const chf = makeTwoPinPassive(cHf, 'CAP_0603', '100nF', 'C14663', 'C0603', 'VIN_24V', 'GND', schX + 295, schY + 55, pcbX - 1.5, pcbY + 3.5, 'POWER_IN');

      return {
        components: [jComp, tvs.comp, rev.comp, cb.comp, chf.comp],
        wires: [],
        footprints: [jFp, tvs.fp, rev.fp, cb.fp, chf.fp],
        tracks: [],
      };
    },
  },

  charger_tp4056: {
    summary: {
      id: 'charger_tp4056',
      name: '单节锂电充电管理（TP4056 + 充饱双灯指示）',
      category: 'POWER',
      description: '5V 转 4.2V 单节锂电池线性充电芯片 TP4056 (C16581, ESOP-8)，配 1kΩ PROG 电流设定电阻、CHRG 红灯 / STDBY 绿灯与输入输出 10uF 电容。',
      requiredRails: ['5V'],
      providedRails: ['VBAT'],
      keyParts: [
        { role: '锂电充电 IC', part: 'TP4056', lcscPart: 'C16581', footprint: 'ESOP-8' },
        { role: 'PROG 限流电阻', part: '1kΩ 0805', lcscPart: 'C17513', footprint: 'R0805' },
        { role: '充电/充满指示', part: '红/绿 LED 0805', lcscPart: 'C84256', footprint: 'LED0805' },
      ],
      designNotes: [
        'TP4056 ESOP-8 底部散热焊盘须打过孔连至底层 GND 铜皮散热',
        'PROG 接 1.2kΩ 为 1A 充电、接 2kΩ 为 580mA 充电（默认 1kΩ 请按电芯容量调整）',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail }) => {
      const rail = targetRail || '5V';
      const uDes = allocDes('U');
      const rProg = allocDes('R');
      const rLed1 = allocDes('R');
      const rLed2 = allocDes('R');
      const dChrg = allocDes('D');
      const dStdby = allocDes('D');
      const cIn = allocDes('C');
      const cBat = allocDes('C');

      const uPins: SchematicComponent['pins'] = [
        { number: '1', name: 'TEMP', type: 'INPUT', net: 'GND' },
        { number: '2', name: 'PROG', type: 'ANALOG', net: 'TP_PROG' },
        { number: '3', name: 'GND', type: 'GND', net: 'GND' },
        { number: '4', name: 'VCC', type: 'POWER_IN', net: rail },
        { number: '5', name: 'BAT', type: 'POWER_OUT', net: 'VBAT' },
        { number: '6', name: 'STDBY#', type: 'OUTPUT', net: 'TP_STDBY' },
        { number: '7', name: 'CHRG#', type: 'OUTPUT', net: 'TP_CHRG' },
        { number: '8', name: 'CE', type: 'INPUT', net: rail },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'TP4056',
        value: 'TP4056',
        lcscPart: 'C16581',
        footprint: 'ESOP-8',
        category: 'POWER',
        x: schX,
        y: schY,
        width: 125,
        height: 112,
        pins: uPins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'TP4056',
        package: 'ESOP-8',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 6.0,
        height: 5.0,
        pads: makeRectPads(uPins, 6.0, 5.0),
      };
      const rp = makeTwoPinPassive(rProg, 'RES_0805', '1k', 'C17513', 'R0805', 'TP_PROG', 'GND', schX - 95, schY + 20, pcbX - 5.5, pcbY + 2.5);
      const cin = makeTwoPinPassive(cIn, 'CAP_0805', '10uF', 'C15850', 'C0805', rail, 'GND', schX - 95, schY - 25, pcbX - 5.5, pcbY - 2.5, 'POWER_IN');
      const cbt = makeTwoPinPassive(cBat, 'CAP_0805', '10uF', 'C15850', 'C0805', 'VBAT', 'GND', schX + 165, schY - 25, pcbX + 5.5, pcbY - 2.5, 'POWER_IN');
      const rl1 = makeTwoPinPassive(rLed1, 'RES_0805', '1k', 'C17513', 'R0805', rail, 'LED_CHRG_A', schX + 165, schY + 25, pcbX + 5.5, pcbY + 2.0, 'POWER_IN');
      const rl2 = makeTwoPinPassive(rLed2, 'RES_0805', '1k', 'C17513', 'R0805', rail, 'LED_STDBY_A', schX + 165, schY + 65, pcbX + 5.5, pcbY + 5.2, 'POWER_IN');
      const led1 = makeTwoPinPassive(dChrg, 'LED0805-RD', 'RED', 'C84256', 'LED0805', 'LED_CHRG_A', 'TP_CHRG', schX + 245, schY + 25, pcbX + 9.5, pcbY + 2.0);
      const led2 = makeTwoPinPassive(dStdby, 'LED0805-GR', 'GREEN', 'C72043', 'LED0805', 'LED_STDBY_A', 'TP_STDBY', schX + 245, schY + 65, pcbX + 9.5, pcbY + 5.2);

      return {
        components: [uComp, rp.comp, cin.comp, cbt.comp, rl1.comp, rl2.comp, led1.comp, led2.comp],
        wires: [],
        footprints: [uFp, rp.fp, cin.fp, cbt.fp, rl1.fp, rl2.fp, led1.fp, led2.fp],
        tracks: [],
      };
    },
  },

  motor_drv8833: {
    summary: {
      id: 'motor_drv8833',
      name: '双路 H 桥电机驱动（DRV8833CPWPR + 储能退耦）',
      category: 'INTERFACE',
      description: 'TI DRV8833CPWPR (C191171, HTSSOP-16) 2.7V-10.8V 1.5A 双路直流/步进电机驱动，含 nSLEEP 10k 上拉、10uF 储能与 100nF 退耦电容。',
      requiredRails: ['5V'],
      providedRails: [],
      keyParts: [
        { role: '双路 H 桥驱动', part: 'DRV8833CPWPR', lcscPart: 'C191171', footprint: 'HTSSOP-16' },
        { role: 'VM 储能/退耦', part: '10uF + 100nF', lcscPart: 'C15850', footprint: 'C0805' },
        { role: 'nSLEEP 上拉', part: '10kΩ 0603', lcscPart: 'C25804', footprint: 'R0603' },
      ],
      designNotes: [
        'AOUT1/AOUT2/BOUT1/BOUT2 电机驱动线宽 >= 0.6mm，底部散热焊盘打阵列 GND 过孔',
        'nSLEEP 默认通过 10kΩ 上拉或交由 MCU 控制，避免悬空进入休眠态',
      ],
    },
    build: ({ allocDes, schX, schY, pcbX, pcbY, targetRail, signalNetA, signalNetB }) => {
      const rail = targetRail || '5V';
      const in1 = signalNetA || 'MOT_AIN1';
      const in2 = signalNetB || 'MOT_AIN2';
      const uDes = allocDes('U');
      const rSlp = allocDes('R');
      const cBulk = allocDes('C');
      const cHf = allocDes('C');

      const uPins: SchematicComponent['pins'] = [
        { number: '1', name: 'nSLEEP', type: 'INPUT', net: 'MOT_NSLEEP' },
        { number: '2', name: 'AOUT1', type: 'OUTPUT', net: 'MOT_A1' },
        { number: '5', name: 'AOUT2', type: 'OUTPUT', net: 'MOT_A2' },
        { number: '7', name: 'BOUT2', type: 'OUTPUT', net: 'MOT_B2' },
        { number: '10', name: 'BOUT1', type: 'OUTPUT', net: 'MOT_B1' },
        { number: '12', name: 'VM', type: 'POWER_IN', net: rail },
        { number: '13', name: 'GND', type: 'GND', net: 'GND' },
        { number: '15', name: 'AIN2', type: 'INPUT', net: in2 },
        { number: '16', name: 'AIN1', type: 'INPUT', net: in1 },
      ];
      const uComp: SchematicComponent = {
        id: `blk-sch-${uDes}`,
        designator: uDes,
        name: 'DRV8833CPWPR',
        value: 'DRV8833',
        lcscPart: 'C191171',
        footprint: 'HTSSOP-16',
        category: 'INTERFACE',
        x: schX,
        y: schY,
        width: 135,
        height: 125,
        pins: uPins,
      };
      const uFp: PcbFootprint = {
        id: `blk-pcb-${uDes}`,
        designator: uDes,
        name: 'DRV8833',
        package: 'HTSSOP-16',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 6.4,
        height: 5.2,
        pads: makeRectPads(uPins, 6.4, 5.2),
      };
      const rs = makeTwoPinPassive(rSlp, 'RES_0603', '10k', 'C25804', 'R0603', rail, 'MOT_NSLEEP', schX + 165, schY - 20, pcbX - 5.5, pcbY - 2.0, 'POWER_IN');
      const cb = makeTwoPinPassive(cBulk, 'CAP_0805', '10uF', 'C15850', 'C0805', rail, 'GND', schX + 165, schY + 25, pcbX + 5.5, pcbY - 2.0, 'POWER_IN');
      const chf = makeTwoPinPassive(cHf, 'CAP_0603', '100nF', 'C14663', 'C0603', rail, 'GND', schX + 165, schY + 70, pcbX + 5.5, pcbY + 2.5, 'POWER_IN');

      return {
        components: [uComp, rs.comp, cb.comp, chf.comp],
        wires: [],
        footprints: [uFp, rs.fp, cb.fp, chf.fp],
        tracks: [],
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
    label: `实例化内置模块: ${def.summary.name}`,
    mode,
    projectName: mode === 'new_project' ? def.summary.name : undefined,
    description: `${def.summary.description}（目标供电轨: ${pickedRail}）`,
    evidenceRefs: [
      {
        sourceType: 'audit_rule',
        sourceId: `block:${opts.blockId}`,
        label: `内置电路模块 ${def.summary.name}`,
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
