import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('designs/TideBot');
const capRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence/hand-v3/before/capture.json'), 'utf8'));
const pcb = (capRaw.project || capRaw).pcb;
const board = (capRaw.project || capRaw).board;
const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'enclosure/spec.json'), 'utf8'));

const byDes = Object.fromEntries(pcb.footprints.map((f: any) => [f.designator, f]));
const j2 = byDes['J2'];
const u1 = byDes['U1'];
const bw = board.widthMm; // 54.00
const bh = board.heightMm; // 59.99

// Rear LCD physical dimensions from vendor drawing & spec.json
const lcdPcbW = 32.0;
const lcdPcbH = 43.72;
const lcdPanelW = 32.0;
const lcdPanelH = 33.72;
const lcdAaW = 27.72;
const lcdAaH = 27.72;
const rowOffsetNom = 2.0; // nominal pin row center distance from LCD top edge (UNVERIFIED — needs caliper!)

// J2 on BOTTOM layer at (27, 51), rot=180
// Screen hangs downward (-Y) from top edge y = j2.y + rowOffsetNom = 53.0
const lcdBox = {
  x0: +(j2.x - lcdPcbW / 2).toFixed(2),
  x1: +(j2.x + lcdPcbW / 2).toFixed(2),
  y0: +(j2.y + rowOffsetNom - lcdPcbH).toFixed(2),
  y1: +(j2.y + rowOffsetNom).toFixed(2),
};

// Check pin order of J2 looking from front of LCD with USB edge down
const j2PadsSorted = [...j2.pads].sort((a: any, b: any) => b.x - a.x).map((p: any) => ({
  num: p.number,
  net: p.net,
  absX: +(j2.x + p.x).toFixed(2),
  absY: +(j2.y + p.y).toFixed(2),
}));

// Check all BOTTOM components vs LCD projection box
const bottomParts = pcb.footprints.filter((f: any) => f.layer === 'BOTTOM' && f.designator !== 'J2').map((f: any) => {
  const hw = f.width / 2, hh = f.height / 2;
  const x0 = f.x - hw, x1 = f.x + hw, y0 = f.y - hh, y1 = f.y + hh;
  const ox = Math.min(x1, lcdBox.x1) - Math.max(x0, lcdBox.x0);
  const oy = Math.min(y1, lcdBox.y1) - Math.max(y0, lcdBox.y0);
  const distY = y1 < lcdBox.y0 ? +(lcdBox.y0 - y1).toFixed(2) : (y0 > lcdBox.y1 ? +(y0 - lcdBox.y1).toFixed(2) : 0);
  const distX = x1 < lcdBox.x0 ? +(lcdBox.x0 - x1).toFixed(2) : (x0 > lcdBox.x1 ? +(x0 - lcdBox.x1).toFixed(2) : 0);
  return {
    des: f.designator, x: +f.x.toFixed(2), y: +f.y.toFixed(2), w: +f.width.toFixed(2), h: +f.height.toFixed(2),
    overlapMm: ox > 0 && oy > 0 ? [+ox.toFixed(2), +oy.toFixed(2)] : null,
    clearanceMm: ox > 0 && oy > 0 ? 0 : +Math.hypot(distX, distY).toFixed(2),
  };
});

// Check antenna keepout horizontal margin (U1 antenna x in [0..9.0], y in [21.5..40.5])
const antClearanceMm = +(lcdBox.x0 - 9.0).toFixed(2);

// Check Y-axis flip alignment of all 8 enclosure cutouts (flipped X' = bw - x)
const sideMap: Record<string, string> = { J1: 'front', J6: 'front', J4: 'back', J3: 'back', J5: 'right', J7: 'left', SW2: 'left', SW1: 'left' };
const cutoutAudit = spec.cutouts.map((c: any) => {
  const m = c.id.match(/cut-(.+)/);
  const des = m ? m[1] : '';
  const f = byDes[des];
  if (!f) return { id: c.id, missing: true };
  const flippedX = +(bw - f.x).toFixed(2);
  const expectedOffset = (c.side === 'front' || c.side === 'back') ? flippedX : +f.y.toFixed(2);
  const deltaMm = +(c.offsetMm - expectedOffset).toFixed(2);
  return {
    id: c.id, des, side: c.side, expectedSide: sideMap[des],
    pcbXY: [+f.x.toFixed(2), +f.y.toFixed(2)],
    flippedX,
    specOffsetMm: c.offsetMm,
    expectedOffsetMm: expectedOffset,
    deltaMm,
    zBottomMm: c.zBottomMm,
    heightMm: c.heightMm,
    ok: c.side === sideMap[des] && Math.abs(deltaMm) <= 0.25,
  };
});

// Check BLK backlight net directly from live schematic netlist
const schJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence/hand-v3/before/liveSch.json'), 'utf8'));
const s = schJson.net.replace(/\r/g, '');
const blkBlock = (s.match(/^\(\nLCD_BLK[ \t]*\n([\s\S]*?)\n\)/m) || [])[1] || '';
const blkPins = blkBlock.split('\n').map((l: string) => l.trim().split(/\s+/)[0]).filter(Boolean);

// Z-stackup breakdown
const zStack = {
  note: '11.30 mm vendor side-view header height is total pin/body envelope, NOT guaranteed stand-off clearance under LCD PCB',
  pcbThicknessMm: 1.6,
  bottomHeadroomEnclosureMm: spec.inner.bottomHeadroomMm, // 10.5mm (holds ESP32, J1, J6, SW1/2, headers facing DOWN in flipped assembly)
  topHeadroomEnclosureMm: spec.inner.topHeadroomMm, // 8.0mm (holds rear LCD + insulator + bezel clearance)
  estimatedHeaderPlasticMm: 2.5,
  estimatedLcdPcbMm: 1.0,
  estimatedGlassAndFpcMm: 2.2,
  totalRearEnvelopeEstMm: 2.5 + 1.0 + 2.2, // ~5.7mm -> fits within 8.0mm topHeadroom if header trimmed!
  pendingCaliperMeasurements: [
    '1. 4 个 Ø3.50 mm 安装孔的精确中心距（X×Y mm）与相对 8P 排针孔中心偏移',
    '2. 屏幕背面 PCB 上 FPC/稳压/背光器件最大凸起高度（决定两板间最小净距）',
    '3. 实购屏幕是否自带直排针、胶塑高度及针长（穿过主板顶面后需剪脚长度防顶壳/短路）',
    '4. 屏幕 PCB 顶边到 8P 排针中心精确距，以及玻璃/AA 区相对于排针中心的真实偏移（用于校核 28.2×28.2 视窗与棱镜光轴）',
    '5. BLK 引脚上电电路形式：用万用表确认模块板上是否自带背光限流电阻和驱动三极管/MOS，禁止未经确认直接由 GPIO8 (IO8) 上电驱动裸背光！',
  ],
  prismOpticalCheck: '若屏幕上方加装 30×30×30 mm 分光/全反棱镜（单次反射镜像翻转），须在 ST7789 固件 MADCTL (0x36) 中确认 MX/MY/MV 镜像位及颜色顺序 RGB/BGR。',
};

const report = {
  boardMm: [bw, bh],
  j2: { x: +j2.x.toFixed(2), y: +j2.y.toFixed(2), rot: j2.rotation, layer: j2.layer, padsFrontViewUsbDown: j2PadsSorted },
  lcdProjectionProvisional: { box: lcdBox, rowOffsetNomMm: rowOffsetNom, sizeMm: [lcdPcbW, lcdPcbH], panelMm: [lcdPanelW, lcdPanelH], aaMm: [lcdAaW, lcdAaH] },
  antKeepoutToLcdLeftEdgeMm: antClearanceMm,
  bottomParts,
  cutoutAudit,
  blkPins,
  blkWarning: blkPins.length === 2 && blkPins.includes('U1-12') && blkPins.includes('J2-8')
    ? 'HIGH RISK: U1-12 (GPIO8) connects directly to J2-8 (LCD_BLK) with NO external series resistor or transistor. Must verify onboard LCD backlight driver/resistor before powering GPIO8.'
    : 'Check BLK net manually',
  zStack,
};

fs.writeFileSync(path.join(ROOT, 'evidence/hand-v3/t1-rear-mech-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
