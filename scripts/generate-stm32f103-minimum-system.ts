import fs from 'node:fs/promises';
import path from 'node:path';
import { autoLayoutAndRouteDesign } from '../src/lib/autoLayoutEngine.ts';
import { runCoDesignAuditWithReport } from '../src/lib/edaAnalyzer.ts';
import { verifyAndEnrichDesignParts } from '../src/lib/lcscLookup.ts';
import type { EdaProject, SchematicComponent, SchematicPin } from '../src/types/eda.ts';

const parts: Array<{
  designator: string;
  name: string;
  value: string;
  lcscPart: string;
  footprint: string;
  category: SchematicComponent['category'];
  pins: SchematicPin[];
}> = [];

const push = (
  designator: string,
  name: string,
  value: string,
  lcscPart: string,
  footprint: string,
  category: SchematicComponent['category'],
  pins: SchematicPin[]
) => parts.push({ designator, name, value, lcscPart, footprint, category, pins });

const pin = (number: string, name: string, net?: string, type: SchematicPin['type'] = 'IO'): SchematicPin => ({
  number, name, ...(net ? { net } : {}), type: net ? type : 'NC',
});

const mcuPinNames = [
  'VBAT', 'PC13-TAMPER', 'PC14-OSC32_IN', 'PC15-OSC32_OUT', 'PD0-OSC_IN', 'PD1-OSC_OUT', 'NRST', 'VSSA', 'VDDA',
  'PA0-WKUP', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB2-BOOT1', 'PB10', 'PB11', 'VSS', 'VDD',
  'PB12', 'PB13', 'PB14', 'PB15', 'PA8', 'PA9-USART1_TX', 'PA10-USART1_RX', 'PA11-USB_DM', 'PA12-USB_DP', 'PA13-SWDIO',
  'VSS', 'VDD', 'PA14-SWCLK', 'PA15', 'PB3', 'PB4', 'PB5', 'PB6', 'PB7', 'BOOT0', 'PB8', 'PB9', 'VSS', 'VDD',
];
const mcuNet = new Map<number, string>([
  [1, '3V3'], [2, 'PC13_LED_K'], [7, 'NRST'], [8, 'GND'], [9, '3V3'], [23, 'GND'], [24, '3V3'], [30, 'USART1_TX'],
  [31, 'USART1_RX'], [34, 'SWDIO'], [35, 'GND'], [36, '3V3'],
  [37, 'SWCLK'], [44, 'BOOT0'], [47, 'GND'], [48, '3V3'],
]);
push('U1', 'STM32F103C8T6 ARM Cortex-M3', 'STM32F103C8T6', 'C8734', 'LQFP-48', 'MCU',
  mcuPinNames.map((name, i) => pin(String(i + 1), name, mcuNet.get(i + 1), /^(VSS|VSSA|GND)/.test(name) ? 'GND' : /^(VDD|VDDA|VBAT)/.test(name) ? 'POWER_IN' : 'IO')));

push('U2', 'CH340C USB UART bridge', 'CH340C', 'C84681', 'SOP-16', 'INTERFACE', [
  pin('1', 'GND', 'GND', 'GND'), pin('2', 'TXD', 'USART1_RX', 'OUTPUT'), pin('3', 'RXD', 'USART1_TX', 'INPUT'),
  pin('4', 'V3', '3V3', 'POWER_IN'), pin('5', 'UD+', 'USB_DP'), pin('6', 'UD-', 'USB_DM'),
  ...Array.from({ length: 9 }, (_, i) => pin(String(i + 7), 'NC')),
  pin('16', 'VCC', '3V3', 'POWER_IN'),
]);
push('U3', 'AMS1117-3.3 linear regulator', 'AMS1117-3.3', 'C6186', 'SOT-223', 'POWER', [
  pin('1', 'GND', 'GND', 'GND'), pin('2', 'VOUT', '3V3', 'POWER_OUT'), pin('3', 'VIN', 'USB_5V', 'POWER_IN'),
  pin('4', 'TAB', '3V3', 'POWER_IN'),
]);

const usbPins: SchematicPin[] = [
  pin('A1', 'GND', 'GND', 'GND'), pin('A4', 'VBUS', 'USB_5V', 'POWER_OUT'), pin('A5', 'CC1', 'USB_CC1'),
  pin('A6', 'D+', 'USB_DP'), pin('A7', 'D-', 'USB_DM'), pin('A9', 'VBUS', 'USB_5V', 'POWER_IN'),
  pin('A12', 'GND', 'GND', 'GND'), pin('B1', 'GND', 'GND', 'GND'), pin('B4', 'VBUS', 'USB_5V', 'POWER_IN'),
  pin('B5', 'CC2', 'USB_CC2'), pin('B6', 'D+', 'USB_DP'), pin('B7', 'D-', 'USB_DM'),
  pin('B9', 'VBUS', 'USB_5V', 'POWER_IN'), pin('B12', 'GND', 'GND', 'GND'),
  pin('S1', 'SHIELD', 'GND', 'GND'), pin('S2', 'SHIELD', 'GND', 'GND'),
];
push('J1', 'USB Type-C receptacle, USB 2.0', 'USB-C', 'C2765186', 'USB-TYPE-C-16P', 'CONNECTOR', usbPins);

const resistor = (d: string, value: string, code: string, a: string, b: string, footprint = 'R0603') =>
  push(d, `Resistor ${value}`, value, code, footprint, 'PASSIVE', [pin('1', '1', a), pin('2', '2', b)]);
const capacitor = (d: string, value: string, code: string, a: string, b = 'GND', footprint = 'C0603') =>
  push(d, `Capacitor ${value}`, value, code, footprint, 'PASSIVE', [pin('1', '1', a), pin('2', '2', b)]);

resistor('R1', '5.1kΩ', 'C25879', 'USB_CC1', 'GND');
resistor('R2', '5.1kΩ', 'C25879', 'USB_CC2', 'GND');
resistor('R3', '10kΩ', 'C17414', 'NRST', '3V3', 'R0805');
resistor('R4', '10kΩ', 'C17414', 'BOOT0', 'GND', 'R0805');
resistor('R5', '1kΩ', 'C17513', '3V3', 'LED_A', 'R0805');
capacitor('C1', '10uF', 'C15849', 'USB_5V', 'GND', 'C0805');
capacitor('C2', '10uF', 'C15849', '3V3', 'GND', 'C0805');
capacitor('C3', '100nF', 'C14663', '3V3');
capacitor('C4', '100nF', 'C14663', '3V3');
capacitor('C5', '100nF', 'C14663', '3V3');
capacitor('C6', '100nF', 'C14663', '3V3');
capacitor('C7', '100nF', 'C14663', 'NRST');
push('D1', 'LED0805-RD user indicator', 'LED red', 'C84256', 'LED0805', 'PASSIVE', [
  pin('1', 'K', 'PC13_LED_K'), pin('2', 'A', 'LED_A'),
]);
push('SW1', 'Reset push button', 'RESET', 'C318884', 'SW-SMD_4P', 'INTERFACE', [
  pin('1', '1', 'NRST'), pin('2', '2', 'GND'),
]);
push('J2', 'SWD programming header, custom pin order', 'SWD 1x4', 'C5116483', 'HDR-TH_4P-P2.54-V-M-1', 'CONNECTOR', [
  pin('1', '3V3', '3V3', 'POWER_IN'), pin('2', 'SWDIO', 'SWDIO'), pin('3', 'SWCLK', 'SWCLK'), pin('4', 'GND', 'GND', 'GND'),
]);
push('J3', 'UART console header', 'UART 1x3', 'C5116482', 'HDR-TH_3P-P2.54-V-M-1', 'CONNECTOR', [
  pin('1', 'GND', 'GND', 'GND'), pin('2', 'TX', 'USART1_TX', 'OUTPUT'), pin('3', 'RX', 'USART1_RX', 'INPUT'),
]);

const { components, report: partVerification } = verifyAndEnrichDesignParts(parts.map((part, i) => ({
  id: `stm32-min-${part.designator.toLowerCase()}`,
  ...part,
  x: 90 + (i % 5) * 170,
  y: 90 + Math.floor(i / 5) * 120,
  width: 110,
  height: 78,
})));

const boardWidthMm = Number(process.env.STM32_BOARD_WIDTH_MM) || 64;
const boardHeightMm = Number(process.env.STM32_BOARD_HEIGHT_MM) || 50;

const layout = autoLayoutAndRouteDesign({
  label: 'STM32F103C8T6 Minimum System',
  description: 'Compact 2-layer STM32F103C8T6 development minimum system with USB-C power/UART, SWD, reset and boot strap.',
  userPrompt: 'STM32F103C8T6 compact minimum system, USB Type-C USB2 power, CH340C UART, SWD 1x4, reset, BOOT0. Native EDA autorouting prohibited. Generate local preview only.',
  boardWidthMm,
  boardHeightMm,
  boardShape: 'rounded',
  includeGndPour: true,
  components,
  stage: 'full',
});

const project: EdaProject = {
  id: 'stm32f103c8t6-minimum-system-2026-12-15',
  name: 'STM32F103C8T6 紧凑最小系统板',
  description: 'USB-C 供电与 USB-UART、SWD、NRST、BOOT0、状态 LED。当前文件为离线设计预览，未经目标 EDA 工程验证。',
  sourceFormat: 'ai-generated',
  board: {
    widthMm: layout.boardWidthMm,
    heightMm: layout.boardHeightMm,
    layers: 2,
    minTraceMm: 0.127,
    minSpaceMm: 0.127,
    minDrillMm: 0.3,
    shape: layout.boardShape,
    outline: layout.boardOutline,
  },
  schematic: { components, wires: layout.schematicWires },
  pcb: {
    footprints: layout.pcbFootprints,
    tracks: layout.pcbTracks,
    vias: layout.pcbVias,
    zones: layout.pcbZones,
    customPads: layout.pcbCustomPads,
  },
  datasheets: [],
};

const audit = runCoDesignAuditWithReport(project);
const result = {
  status: 'offline_preview_requires_manual_engineering_review',
  generatedAt: new Date().toISOString(),
  nativeLcedaAutoroutingUsed: false,
  project,
  partVerification,
  layoutMetrics: {
    componentCount: components.length,
    footprintCount: layout.pcbFootprints.length,
    trackCount: layout.pcbTracks.length,
    viaCount: layout.pcbVias.length,
    zoneCount: layout.pcbZones.length,
    courtyardOverlapFindings: audit.findings.filter((finding) => finding.code === 'PCB-COURTYARD-01').length,
    errorCount: audit.findings.filter((finding) => finding.severity === 'error').length,
    warningCount: audit.findings.filter((finding) => finding.severity === 'warning').length,
  },
  audit,
  unresolvedFindings: audit.findings.map((finding) => ({
    code: finding.code,
    severity: finding.severity,
    title: finding.title,
    nets: finding.affectedNets,
    designators: finding.affectedDesignators,
    fixSuggestion: finding.fixSuggestion,
  })),
  engineeringNotes: [
    `Board outline ${layout.boardWidthMm} x ${layout.boardHeightMm} mm, rounded corners, 2 copper layers.`,
    'Local A* geometry is a visual routing proposal only. No native EDA autorouter was invoked.',
    'STM32 pin map follows the common STM32F103C8T6 LQFP48 numbering and requires datasheet cross-check before use.',
    'USB-C symbol pin-number mapping must be verified against the target editor library before writing the real project.',
    'USB data lines have no ESD protector in this draft. The local block catalog mentions USBLC6-2SC6/C7519, but its pin mapping is not in the verified part index. Verify the real library symbol and datasheet pinout before adding it.',
    'AMS1117-3.3 is compact in part count but has about 1.1 V dropout. Verify input minimum and thermal rise for the intended load.',
    'SWD 1x4 connector uses the explicitly labeled order 3V3, SWDIO, SWCLK, GND.',
    'USB-C device-side CC pins each use a 5.1 kOhm pull-down to GND.',
    'Do not export manufacturing files or order boards from this unverified preview.',
  ],
};

const outDir = path.resolve(process.cwd(), 'data', 'designs', 'stm32f103c8t6-minimum-system');
await fs.mkdir(outDir, { recursive: true });
const scale = 14;
const pad = 36;
const svgW = project.board.widthMm * scale + pad * 2;
const svgH = project.board.heightMm * scale + pad * 2 + 48;
const sx = (x: number) => pad + x * scale;
const sy = (y: number) => pad + y * scale;
const esc = (value: string) => value.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const routeSvg = layout.pcbTracks.map((track) => {
  const points = track.points.map((point) => `${sx(point.x)},${sy(point.y)}`).join(' ');
  const stroke = track.layer === 'BOTTOM' ? '#64748b' : track.net === 'USB_DP' || track.net === 'USB_DM' ? '#7c3aed' : '#d97706';
  const dash = track.layer === 'BOTTOM' ? ' stroke-dasharray="4 3"' : '';
  return `<polyline points="${points}" fill="none" stroke="${stroke}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"${dash} opacity=".78"><title>${esc(track.net)} · ${track.layer} · ${track.widthMm} mm</title></polyline>`;
}).join('\n');
const fpSvg = layout.pcbFootprints.map((fp) => {
  const x = sx(fp.x - fp.width / 2), y = sy(fp.y - fp.height / 2);
  const w = fp.width * scale, h = fp.height * scale;
  const pads = fp.pads.slice(0, 20).map((item) => `<circle cx="${sx(fp.x + item.x)}" cy="${sy(fp.y + item.y)}" r="2.2" fill="#f8fafc" stroke="#475569" stroke-width=".8"><title>${esc(item.number)} ${esc(item.net || 'NC')}</title></circle>`).join('');
  return `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${/^U/.test(fp.designator) ? 5 : 2}" fill="#e2e8f0" stroke="#334155" stroke-width="1.2"><title>${esc(fp.designator)} · ${esc(fp.name)} · ${esc(fp.package)}</title></rect>${pads}<text x="${sx(fp.x)}" y="${sy(fp.y) + 4}" text-anchor="middle" font-family="sans-serif" font-size="9" font-weight="700" fill="#0f172a">${esc(fp.designator)}</text></g>`;
}).join('\n');
const zoneSvg = layout.pcbZones.map((zone) => `<rect x="${sx(zone.x)}" y="${sy(zone.y)}" width="${zone.width * scale}" height="${zone.height * scale}" rx="4" fill="#0f766e" opacity=".09" stroke="#0f766e" stroke-dasharray="6 4"><title>${esc(zone.net)} ${zone.layer} copper pour proposal</title></rect>`).join('\n');
const boardSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">
<rect width="100%" height="100%" fill="#f8fafc"/><text x="${pad}" y="22" font-family="sans-serif" font-size="15" font-weight="700" fill="#0f172a">STM32F103C8T6 · ${project.board.widthMm} × ${project.board.heightMm} mm · LOCAL PREVIEW</text>
<path d="${layout.boardOutline.map((p, i) => `${i ? 'L' : 'M'} ${sx(p.x)} ${sy(p.y)}`).join(' ')} Z" fill="#d9f4e6" stroke="#0f766e" stroke-width="3"/>
${zoneSvg}
${routeSvg}
${fpSvg}
<g font-family="sans-serif" font-size="10" fill="#334155"><text x="${pad}" y="${svgH - 28}">橙色：顶层预览  ·  紫色：USB 数据线预览  ·  灰色虚线：底层预览  ·  实际走线需人工完成</text><text x="${pad}" y="${svgH - 12}">未调用嘉立创 EDA 原生自动布线。请以编辑器中的真实封装、板框和人工复核为准。</text></g>
</svg>`;
const blockDiagramSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="430" viewBox="0 0 1080 430">
<defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L0,6 L9,3 z" fill="#64748b"/></marker></defs>
<rect width="100%" height="100%" fill="#f8fafc"/><text x="32" y="38" font-family="sans-serif" font-size="23" font-weight="700" fill="#0f172a">最小系统板：从接口到核心</text>
<g font-family="sans-serif" text-anchor="middle"><g fill="#fff" stroke="#2563eb" stroke-width="2">
<rect x="35" y="95" width="185" height="88" rx="14"/><rect x="290" y="80" width="210" height="116" rx="14"/><rect x="585" y="80" width="210" height="116" rx="14"/><rect x="855" y="80" width="190" height="116" rx="14"/>
<rect x="585" y="270" width="210" height="82" rx="14" stroke="#7c3aed"/><rect x="855" y="270" width="190" height="82" rx="14" stroke="#7c3aed"/>
</g><g fill="#0f172a"><text x="127" y="127" font-size="17" font-weight="700">J1 · USB-C</text><text x="127" y="153" font-size="13">VBUS · CC1 / CC2</text>
<text x="395" y="116" font-size="17" font-weight="700">U3 · AMS1117-3.3</text><text x="395" y="144" font-size="13">USB_5V → 3V3</text><text x="395" y="168" font-size="12">C1 / C2 储能与滤波</text>
<text x="690" y="116" font-size="17" font-weight="700">U1 · STM32F103C8T6</text><text x="690" y="144" font-size="13">USART1 · NRST · BOOT0</text><text x="690" y="168" font-size="12">PC13 状态灯</text>
<text x="950" y="116" font-size="17" font-weight="700">J2 · SWD</text><text x="950" y="144" font-size="13">3V3 · SWDIO</text><text x="950" y="168" font-size="13">SWCLK · GND</text>
<text x="690" y="302" font-size="17" font-weight="700">U2 · CH340C</text><text x="690" y="328" font-size="13">USB ↔ UART</text>
<text x="950" y="302" font-size="17" font-weight="700">J3 · UART</text><text x="950" y="328" font-size="13">GND · TX · RX</text>
</g></g>
<g fill="none" stroke="#64748b" stroke-width="2.5" marker-end="url(#arrow)"><path d="M220 128 H290"/><path d="M500 128 H585"/><path d="M795 128 H855"/><path d="M220 155 C340 250 470 310 585 310"/><path d="M795 310 H855"/><path d="M690 270 V196"/></g>
<g font-family="sans-serif" font-size="11" fill="#475569"><text x="310" y="250">USB 数据线只接 CH340C</text><text x="827" y="246">USART1 交叉收发</text><text x="40" y="398">复位：R3 + C7 + SW1　·　启动：BOOT0 10kΩ 下拉　·　USB-C：双 5.1kΩ CC 下拉</text></g>
</svg>`;
await fs.writeFile(path.join(outDir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');
await fs.writeFile(path.join(outDir, 'board-preview.svg'), boardSvg, 'utf8');
await fs.writeFile(path.join(outDir, 'system-block-diagram.svg'), blockDiagramSvg, 'utf8');
await fs.writeFile(path.join(outDir, 'design-preview.json'), JSON.stringify(result, null, 2), 'utf8');
const bom = components.map((component) => `${component.designator}\t${component.value}\t${component.lcscPart}\t${component.footprint}`).join('\n');
await fs.writeFile(path.join(outDir, 'bom.tsv'), `Designator\tValue\tLCSC Part\tPackage\n${bom}\n`, 'utf8');
const processRecord = `# STM32F103C8T6 紧凑最小系统板 · 设计过程记录

## 当前状态

- 记录时间：${result.generatedAt}
- 项目阶段：离线设计预览，尚未写入嘉立创 EDA 客户端
- 核心方案：STM32F103C8T6 + CH340C USB-UART + USB-C 供电 + SWD + NRST/BOOT0
- PCB 预览：${project.board.widthMm} × ${project.board.heightMm} mm，圆角双层板
- 已选择器件：${components.length} 个；本地封装预览：${layout.pcbFootprints.length} 个
- 本地走线候选：${layout.pcbTracks.length} 段 / ${layout.pcbVias.length} 过孔；此项仅为离线算法预览，不是已完成的正式布线
- 使用嘉立创 EDA 原生自动布线：否
- 确定性规则检查：${result.layoutMetrics.errorCount} 个错误，${result.layoutMetrics.warningCount} 个警告。当前错误包含有意未完成的人工布线网络，因此不能宣称设计通过

## 设计决策

1. 使用 USB-C 仅接入 USB 2.0、VBUS 和 CC。CC1/CC2 各以 5.1 kΩ 接地，作为设备端取电识别。
2. USB_5V 经 AMS1117-3.3 生成 3V3，输入和输出均放置 10 µF 电容，并为主控电源脚放置 100 nF 去耦。
3. CH340C 使用 3V3 供电，TXD/RXD 交叉连接 STM32 USART1，USB D+/D- 只连接 CH340C。STM32 的 USB 引脚预留未连接，避免把 MCU USB 与 USB-UART 芯片并接。
4. SWD 1×4 排针顺序明确标为 3V3、SWDIO、SWCLK、GND。
5. NRST 使用 10 kΩ 上拉、100 nF 电容和复位按键。BOOT0 使用 10 kΩ 下拉。
6. 状态灯由 3V3 经 1 kΩ 限流驱动至 PC13，采用低电平点亮拓扑。
7. 为减小板面积，初稿采用 MCU 内部高速时钟，未放置外部 8 MHz 晶振。可在后续版本加焊盘预留。

## 阶段记录

| 阶段 | 操作 | 产物与核对 |
|---|---|---|
| 0 · 工程确认 | 尝试通过 CLI 与本地只读服务确认当前空白工程 | 两路查询无有效返回，无法确认目标会话；未写入客户端 |
| 1 · 架构规划 | 整理 USB-C 供电、USB-UART、复位、BOOT0、SWD 网络 | 20 个器件，料号来自工程内置已验证目录 |
| 2 · 原理图草稿 | 在本地 EdaProject 模型中生成器件和连接网络 | project.json；真实 EDA 符号引脚映射尚未读取 |
| 3 · 紧凑摆件 | 在 ${project.board.widthMm} × ${project.board.heightMm} mm 外形内进行本地封装摆放与碰撞检查 | ${result.layoutMetrics.courtyardOverlapFindings} 个装配间距告警 |
| 4 · 布线规划 | 仅生成工作台本地几何预览并运行规则检查 | ${layout.pcbTracks.length} 段本地候选；无 EDA 原生布线调用；仍有待人工处理网络 |
| 5 · 后续验证 | 在确认目标工程和真实库封装后，逐页复核并手动布线 | 客户端会话确认前不进行桌面写入 |

## 科普视频建议镜头（约 75 秒）

| 时间 | 镜头与旁白要点 | 屏幕标注 |
|---|---|---|
| 00–08 秒 | 展示目标：一块可以供电、串口下载、SWD 调试的最小系统 | “先把学习、调试和供电入口放进一块小板” |
| 08–20 秒 | 演示 USB-C 的 VBUS 与 CC1/CC2 连接，解释两颗 5.1 kΩ 下拉的角色 | “Type-C 设备端要分别处理 CC1 和 CC2” |
| 20–34 秒 | 从 USB_5V 追踪到 AMS1117，再到 3V3 与 MCU 去耦电容 | “电源链路逐级转换，去耦靠近负载” |
| 34–47 秒 | 展示 CH340C 的 TXD→MCU RX、RXD→MCU TX，并强调 USB 数据只接一个接口芯片 | “串口收发需要交叉，USB 数据通路不能并接” |
| 47–58 秒 | 高亮 NRST、BOOT0 和标明顺序的 SWD 排针 | “复位、启动模式和在线调试都要可达” |
| 58–75 秒 | 展示紧凑布局和尚待人工处理的走线，再提醒检查封装、ESD 和热设计 | “预览不是制造文件，设计师仍需完成真实布线和复核” |

## 未解决与验证边界

1. 本地 CLI 没有返回会话列表，无法确认空白工程对应哪个项目或图页；所以草稿尚未写入 EDA。
2. C8734、C84681、C2765186 等料号来自本地索引，不代表目标客户端实时库已确认对应同一符号、焊盘与封装方向。
3. USB-C 接口没有 ESD 保护器件。正式版本应选择低电容 USB 保护器并按器件布局指南放置。
4. AMS1117 压差与热耗散取决于输入最低电压和负载电流，必须代入实际工作条件复核。
5. 走线、过孔、铺铜和板框现在都是离线候选。当前待处理网络为 PC13_LED_K、SWDIO、SWCLK、BOOT0；USB_CC2 与 USB_DP 局部间距约 0.124 mm，低于本地配置的 0.127 mm 门槛；USB_DP/USB_DM 长度偏差提示为 3.11 mm。逐项修复并在真实 EDA 复核前，不应导出 Gerber 或投板。
6. 本次没有调用 EDA 客户端自动布线，也没有修改真实图纸。
`;
await fs.writeFile(path.join(outDir, 'process-record.md'), processRecord, 'utf8');
console.log(JSON.stringify({ outDir, ...result.layoutMetrics, boardMm: `${project.board.widthMm}x${project.board.heightMm}`, nativeLcedaAutoroutingUsed: false, unverifiedParts: partVerification.filter((item) => item.status === 'unverified').map((item) => item.designator) }, null, 2));
