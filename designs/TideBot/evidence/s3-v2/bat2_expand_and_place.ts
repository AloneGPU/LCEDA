import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';

// Board dimensions: 54.0 x 60.0 mm, R=3.0 mm rounded corners
const BW = 54.0;
const BH = 60.0;
const BR = 3.0;

// Build 36-vertex rounded outline polygon in mil
const W_MIL = Math.round(BW / 0.0254);
const H_MIL = Math.round(BH / 0.0254);
const R_MIL = Math.round(BR / 0.0254);
const SEGS = 8;
const roundedCoords: number[] = [];
const corners: Array<[number, number, number]> = [
  [W_MIL - R_MIL, R_MIL, -Math.PI / 2],
  [W_MIL - R_MIL, H_MIL - R_MIL, 0],
  [R_MIL, H_MIL - R_MIL, Math.PI / 2],
  [R_MIL, R_MIL, Math.PI],
];
for (const [cx, cy, a0] of corners) {
  for (let i = 0; i <= SEGS; i++) {
    const a = a0 + (i / SEGS) * (Math.PI / 2);
    roundedCoords.push(Math.round(cx + R_MIL * Math.cos(a)), Math.round(cy + R_MIL * Math.sin(a)));
  }
}
roundedCoords.push(roundedCoords[0], roundedCoords[1]);

const PLACEMENTS: Record<string, { x: number; y: number; rot: number }> = {
  // Elevated 1.54" IPS ST7789 LCD (shadow x=[11..43], y=[9.78..53.50], AA centered at (27,31.14))
  J2:  { x: 27.0, y: 51.0, rot: 0 },
  // ESP32-S3-WROOM-1-N16R8 rotated 90° CCW (antenna on -X: x=[1.61..9.12], y=[22..40])
  U1:  { x: 18.0, y: 31.0, rot: 90 },

  // --- Exposed Top Strip (y > 53.50) ---
  J4:  { x: 18.0, y: 56.8, rot: 0 },  // UART 4P
  J3:  { x: 36.0, y: 56.8, rot: 0 },  // I2C 4P

  // --- Exposed Bottom Strip (y < 9.5) ---
  J1:  { x: 27.0, y: 3.8,  rot: 0 },  // Type-C
  R1:  { x: 19.6, y: 2.2,  rot: 0 },  // CC1 5.1k
  R2:  { x: 19.6, y: 4.8,  rot: 0 },  // CC2 5.1k
  D1:  { x: 24.0, y: 9.2,  rot: 0 },  // USBLC6 ESD
  R8:  { x: 23.0, y: 12.8, rot: 0 },  // USB D- 22R
  R9:  { x: 26.8, y: 12.8, rot: 0 },  // USB D+ 22R
  F1:  { x: 35.6, y: 3.8,  rot: 0 },  // PTC fuse
  J6:  { x: 12.6, y: 4.4,  rot: 0 },  // PH2.0-2P LiPo battery socket (clear of M3_BL(4,4) & MH3(13.5,12.78))
  L1:  { x: 42.2, y: 5.0,  rot: 0 },  // 2.2uH Buck inductor (2.0mm tall, clear of LCD & M3_BR)

  // --- Exposed Left Edge (below antenna y=21.5) ---
  J5:  { x: 4.5,  y: 13.5, rot: 90 }, // 2P external electret mic header

  // --- Exposed Right Edge (x > 43.0) ---
  E1:  { x: 48.2, y: 46.8, rot: 0 },  // Touch pad
  U4:  { x: 47.6, y: 40.5, rot: 0 },  // TTP223 touch IC
  C11: { x: 44.6, y: 43.0, rot: 0 },  // DNP touch cap
  C12: { x: 44.6, y: 37.5, rot: 0 },  // Touch decoupling
  SW1: { x: 49.0, y: 31.8, rot: 90 }, // RST button
  SW2: { x: 49.0, y: 23.4, rot: 90 }, // BOOT button
  J7:  { x: 49.0, y: 13.2, rot: 90 }, // CH340N 4P USB header (y0=7.9, clear of M3_BR(50,4))

  // --- Li-ion Charger (TP4054) + Power Path (AO3401A / B5819W) + BAT_ADC ---
  C19: { x: 19.6, y: 7.8,  rot: 0 },  // 10uF VIN5 near U6
  U6:  { x: 18.0, y: 11.4, rot: 0 },  // TP4054 SOT-23-5
  C20: { x: 12.6, y: 8.6,  rot: 0 },  // 10uF VBAT near J6/U6
  R20: { x: 17.5, y: 14.5, rot: 0 },  // 4.7k PROG (~213mA)
  R21: { x: 21.6, y: 16.0, rot: 0 },  // 2.2k LED1 resistor
  LED1:{ x: 25.0, y: 16.0, rot: 0 },  // KT-0603R charge LED
  D2:  { x: 34.4, y: 7.6,  rot: 0 },  // B5819W SOD-123
  Q1:  { x: 30.8, y: 10.6, rot: 0 },  // AO3401A SOT-23 (D=VBAT, S=VSYS, G=VIN5)
  R19: { x: 34.4, y: 10.8, rot: 0 },  // 100k VIN5 gate pull-down
  R22: { x: 17.5, y: 18.0, rot: 0 },  // 100k BAT_ADC top
  R23: { x: 21.0, y: 19.2, rot: 0 },  // 100k BAT_ADC bot
  C21: { x: 24.8, y: 19.2, rot: 0 },  // 100nF BAT_ADC filter

  // --- Buck 5V/BAT -> 3.3V (SY8089AAAC) ---
  C2:  { x: 30.0, y: 14.2, rot: 0 },  // 10uF VSYS input cap
  U2:  { x: 31.2, y: 18.2, rot: 0 },  // SY8089AAAC SOT-23-5
  C3:  { x: 36.6, y: 20.4, rot: 0 },  // 10uF 3V3 out cap
  C4:  { x: 31.2, y: 21.8, rot: 0 },  // 10uF 3V3 out cap
  R12: { x: 27.6, y: 19.6, rot: 90 }, // 100k FB top
  R13: { x: 27.6, y: 15.8, rot: 90 }, // 22k FB bot

  // --- CH340N (3.3V SOP-8) near J7 & U1 RXD0/TXD0 ---
  U7:  { x: 42.0, y: 20.6, rot: 0 },  // CH340N SOP-8
  C22: { x: 42.0, y: 25.0, rot: 0 },  // 100nF 3V3 decoupling
  R24: { x: 38.0, y: 25.0, rot: 0 },  // 1k TXD->UART_RX
  R25: { x: 38.0, y: 27.6, rot: 0 },  // 1k RXD->UART_TX

  // --- Wide-open SC7A20HTR IMU Quiet Zone (generous clearance for ratlines=0!) ---
  U3:  { x: 35.8, y: 35.4, rot: 0 },
  C8:  { x: 35.8, y: 40.4, rot: 0 },
  C9:  { x: 40.8, y: 35.4, rot: 90 },
  C10: { x: 40.8, y: 30.2, rot: 90 },
  R10: { x: 30.8, y: 38.0, rot: 0 },
  R11: { x: 30.8, y: 32.0, rot: 0 },

  // --- Under-LCD MCU Decoupling & EN/BOOT Pull-ups ---
  C13: { x: 18.0, y: 45.2, rot: 0 },
  C14: { x: 22.8, y: 45.2, rot: 0 },
  C5:  { x: 18.0, y: 42.0, rot: 0 },
  C6:  { x: 22.8, y: 42.0, rot: 0 },
  R3:  { x: 27.8, y: 42.2, rot: 0 },
  C7:  { x: 27.8, y: 45.4, rot: 0 },
  R5:  { x: 32.8, y: 42.2, rot: 0 },
  R7:  { x: 32.8, y: 45.4, rot: 0 },

  // --- Plan A External Electret Mic Preamp (LMV321) ---
  R14: { x: 9.0,  y: 12.2, rot: 0 },  // 2.2k bias
  C16: { x: 9.0,  y: 15.2, rot: 0 },  // 1uF AC coupling
  R15: { x: 9.0,  y: 18.0, rot: 0 },  // 2.2k input
  U5:  { x: 13.0, y: 18.4, rot: 0 },  // LMV321 SOT-23-5
  R16: { x: 13.4, y: 15.2, rot: 0 },  // 100k feedback
  C18: { x: 16.5, y: 17.5, rot: 0 },  // 100pF LPF (moved below to check overlap)
  C15: { x: 14.2, y: 12.4, rot: 0 },  // 100nF U5 decoupling
  R17: { x: 7.4,  y: 8.6,  rot: 0 },  // 100k VREF top
  R18: { x: 9.0,  y: 19.8, rot: 0 },  // 100k VREF bot
  C17: { x: 4.5,  y: 8.6,  rot: 0 },  // 100nF VREF bypass
};

// Re-tune tight spots cleanly so ZERO courtyard collisions occur!
Object.assign(PLACEMENTS, {
  // Bottom-left mic + VREF (strictly clear of MH3(13.5,12.78) r=2.8, M3_BL(4,4) r=2.8, ant y>=21.5)
  J5:  { x: 4.5,  y: 14.0, rot: 90 }, // x=[3.0..6.0], y=[11.2..16.8]
  R17: { x: 4.8,  y: 8.6,  rot: 0 },  // y=[7.75..9.45]
  C17: { x: 8.8,  y: 8.6,  rot: 0 },  // x=[7.45..10.15]
  R18: { x: 8.8,  y: 11.2, rot: 0 },  // x1=10.15 -> d(MH3)=3.4mm
  R14: { x: 8.8,  y: 13.8, rot: 0 },  // x1=10.15 -> d(MH3)=3.4mm
  C16: { x: 8.8,  y: 16.6, rot: 0 },  // d(MH3)=4.7mm
  R15: { x: 8.8,  y: 19.4, rot: 0 },
  U5:  { x: 13.4, y: 18.4, rot: 0 },  // y0=16.8 -> d(MH3)=4.0mm
  C15: { x: 17.6, y: 19.4, rot: 0 },
  R16: { x: 17.6, y: 16.8, rot: 0 },
  C18: { x: 21.4, y: 19.4, rot: 0 },

  // Battery & Charger (J6, C20, U6, C19, R20, R21, LED1)
  J6:  { x: 12.6, y: 4.4,  rot: 0 },  // x=[9.2..16.0], y=[1.8..7.0]
  C20: { x: 13.4, y: 8.6,  rot: 0 },  // y1=9.7 -> d(MH3)=3.08mm
  C19: { x: 19.6, y: 7.4,  rot: 0 },  // x1=21.3 < J1(22.1)
  U6:  { x: 19.0, y: 11.6, rot: 0 },  // x0=17.2 -> d(MH3)=3.7mm
  R20: { x: 18.8, y: 14.6, rot: 0 },  // y1=15.45 < R16(15.95)
  R21: { x: 22.4, y: 14.8, rot: 0 },
  LED1:{ x: 25.6, y: 14.8, rot: 0 },
  R22: { x: 25.2, y: 19.4, rot: 0 },
  R23: { x: 21.6, y: 17.2, rot: 0 },
  C21: { x: 25.2, y: 17.2, rot: 0 },

  // USB protection & series resistors (strictly above J1 y1=7.3)
  D1:  { x: 24.4, y: 9.6,  rot: 0 },  // y0=8.0 > J1(7.3)
  R8:  { x: 23.0, y: 12.4, rot: 0 },
  R9:  { x: 26.8, y: 12.4, rot: 0 },

  // Power path & Buck
  Q1:  { x: 30.8, y: 10.4, rot: 0 },
  D2:  { x: 35.4, y: 7.6,  rot: 0 },
  R19: { x: 35.4, y: 10.8, rot: 0 },
  C2:  { x: 31.4, y: 14.0, rot: 0 },
  U2:  { x: 31.8, y: 18.0, rot: 0 },
  R12: { x: 28.4, y: 19.8, rot: 90 },
  R13: { x: 28.4, y: 15.6, rot: 90 },
  C4:  { x: 31.8, y: 21.8, rot: 0 },
  C3:  { x: 36.6, y: 19.6, rot: 0 },

  // CH340N cluster
  U7:  { x: 42.2, y: 20.2, rot: 0 },
  C22: { x: 42.2, y: 25.0, rot: 0 },
  R24: { x: 37.6, y: 23.6, rot: 0 },
  R25: { x: 37.6, y: 26.6, rot: 0 },
});

function courtyardOf(des: string, rot: number) {
  const p = PLACEMENTS[des];
  if (des === 'U1') return { x0: p.x - 9.0, x1: p.x + 9.2, y0: p.y - 9.0, y1: p.y + 9.0 };
  if (des === 'J2') return { x0: p.x - 10.4, x1: p.x + 10.4, y0: p.y - 1.4, y1: p.y + 1.4 };
  let hx = 1.6, hy = 1.0;
  if (des === 'J1') { hx = 4.9; hy = 3.5; }
  else if (des === 'J3' || des === 'J4' || des === 'J7') { hx = 5.3; hy = 1.5; }
  else if (des === 'J6') { hx = 3.4; hy = 2.6; } // PH2.0-2P TH
  else if (des === 'J5') { hx = 2.8; hy = 1.5; } // 1x2P 2.54mm TH
  else if (des === 'SW1' || des === 'SW2') { hx = 3.5; hy = 2.8; }
  else if (des === 'L1') { hx = 2.3; hy = 2.3; }
  else if (des === 'F1') { hx = 2.1; hy = 1.2; }
  else if (des === 'U7') { hx = 2.8; hy = 3.4; } // CH340N SOP-8
  else if (des === 'D2') { hx = 2.2; hy = 1.1; } // B5819W SOD-123
  else if (des === 'Q1') { hx = 1.8; hy = 1.6; } // AO3401A SOT-23
  else if (des === 'U2' || des === 'U4' || des === 'U5' || des === 'U6' || des === 'D1') { hx = 1.8; hy = 1.6; }
  else if (des === 'U3') { hx = 1.4; hy = 1.4; }
  else if (des === 'E1') { hx = 1.5; hy = 1.5; }
  else if (/^C(2|3|4|5|9|13|19|20)$/.test(des)) { hx = 1.7; hy = 1.1; } // 0805
  else { hx = 1.35; hy = 0.85; } // 0603
  const r = ((rot % 180) + 180) % 180;
  if (r === 90) [hx, hy] = [hy, hx];
  return { x0: p.x - hx, x1: p.x + hx, y0: p.y - hy, y1: p.y + hy };
}

const allDes = Object.keys(PLACEMENTS);
const boxes = allDes.map((des) => ({ des, ...courtyardOf(des, PLACEMENTS[des].rot) }));
const collisions: string[] = [];
for (let i = 0; i < boxes.length; i++) {
  for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (ox > 0 && oy > 0) collisions.push(`${a.des} <-> ${b.des} (${ox.toFixed(2)}x${oy.toFixed(2)}mm)`);
  }
}
const outOfBoard = boxes.filter((b) => b.x0 < 0.4 || b.x1 > BW - 0.4 || (b.des !== 'J1' && b.y0 < 0.4) || b.y1 > BH - 0.4);
const HOLES = [
  { label: 'M3_BL', x: 4.0, y: 4.0, r: 2.8 },
  { label: 'M3_BR', x: 50.0, y: 4.0, r: 2.8 },
  { label: 'M3_TL', x: 4.0, y: 56.0, r: 2.8 },
  { label: 'M3_TR', x: 50.0, y: 56.0, r: 2.8 },
  { label: 'MH1', x: 13.50, y: 50.50, r: 2.8 },
  { label: 'MH2', x: 40.50, y: 50.50, r: 2.8 },
  { label: 'MH3', x: 13.50, y: 12.78, r: 2.8 },
  { label: 'MH4', x: 40.50, y: 12.78, r: 2.8 },
];
const holeHits: string[] = [];
for (const b of boxes) {
  for (const h of HOLES) {
    if (b.des === 'J2' && h.label.startsWith('MH')) continue;
    const cx = Math.max(b.x0, Math.min(h.x, b.x1));
    const cy = Math.max(b.y0, Math.min(h.y, b.y1));
    const d = Math.hypot(cx - h.x, cy - h.y);
    if (d < h.r) holeHits.push(`${b.des} near ${h.label} d=${d.toFixed(2)}mm`);
  }
}
const antHits = boxes.filter((b) => b.des !== 'U1' && Math.min(b.x1, 9.0) > Math.max(b.x0, 0.0) && Math.min(b.y1, 40.5) > Math.max(b.y0, 21.5)).map((b) => b.des);
const tallHits = ['J3', 'J4', 'J5', 'J6', 'J7', 'SW1', 'SW2', 'E1', 'L1'].filter((des) => {
  const b = boxes.find((x) => x.des === des)!;
  return Math.min(b.x1, 43.0) > Math.max(b.x0, 11.0) && Math.min(b.y1, 53.50) > Math.max(b.y0, 9.78);
});

console.log('COUNT:', allDes.length, 'COLLISIONS:', collisions.length, collisions);
console.log('OUT_OF_BOARD:', outOfBoard.length, outOfBoard.map((b) => b.des));
console.log('HOLE_HITS:', holeHits.length, holeHits);
console.log('ANT_HITS:', antHits.length, antHits);
console.log('TALL_HITS_UNDER_LCD:', tallHits.length, tallHits);
if (collisions.length || outOfBoard.length || holeHits.length || antHits.length || tallHits.length) {
  console.error('PRE-CHECK FAILED — fix coordinates before touching PCB1!');
  process.exit(2);
}

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const impRes = await eda.pcb_Document.importChanges();
await new Promise(r => setTimeout(r, 1500));

const MM = 1 / 0.0254;
const PLACE = ${JSON.stringify(PLACEMENTS)};
const comps = await eda.pcb_PrimitiveComponent.getAll();
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 扩板至 54x60mm R3mm 并同步65器件布局');
if (!grp?.groupId) throw Error('no group');
let stats = { clearedLines: 0, clearedVias: 0, clearedPours: 0, clearedRegions: 0, clearedOutlines: 0, clearedM3: 0, moved: 0, m3Created: 0 };
try {
  for (const l of (await eda.pcb_PrimitiveLine.getAll())) {
    if ([1, 2].includes(l.getState_Layer())) { await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId()); stats.clearedLines++; }
  }
  for (const v of (await eda.pcb_PrimitiveVia.getAll())) {
    await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId()); stats.clearedVias++;
  }
  for (const p of (await eda.pcb_PrimitivePour.getAll().catch(() => []))) {
    await eda.pcb_PrimitivePour.delete(p.getState_PrimitiveId()); stats.clearedPours++;
  }
  for (const r of (await eda.pcb_PrimitiveRegion.getAll().catch(() => []))) {
    await eda.pcb_PrimitiveRegion.delete(r.getState_PrimitiveId()); stats.clearedRegions++;
  }
  for (const o of (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11)) {
    await eda.pcb_PrimitivePolyline.delete(o.getState_PrimitiveId()); stats.clearedOutlines++;
  }
  for (const pad of (await eda.pcb_PrimitivePad.getAll())) {
    if (/^M3_/.test(String(pad.getState_PadNumber() || ''))) {
      await eda.pcb_PrimitivePad.delete(pad.getState_PrimitiveId()); stats.clearedM3++;
    }
  }

  // New 54x60mm R=3.0mm rounded outline on layer 11
  const poly = eda.pcb_MathPolygon.createPolygon([${roundedCoords[0]}, ${roundedCoords[1]}, 'L', ${roundedCoords.slice(2).join(', ')}]);
  const made = await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);
  if (!made) throw Error('create 54x60 outline failed');

  // 4x corner M3 (3.2mm = 126 mil) NPTH holes at (4,4), (50,4), (4,56), (50,56)
  const m3s = [
    ['M3_BL', 4.0, 4.0],
    ['M3_BR', 50.0, 4.0],
    ['M3_TL', 4.0, 56.0],
    ['M3_TR', 50.0, 56.0],
  ];
  for (const [label, xm, ym] of m3s) {
    const h = await eda.pcb_PrimitivePad.create(12, label, Math.round(xm * MM), Math.round(ym * MM), 0, ['ELLIPSE', 126, 126], '', ['ROUND', 126], 0, 0, 0, false);
    if (h) stats.m3Created++;
  }

  const unplaced = [];
  for (const c of comps) {
    const des = c.getState_Designator();
    const t = PLACE[des];
    if (!t) { unplaced.push(des); continue; }
    await eda.pcb_PrimitiveComponent.modify(c.getState_PrimitiveId(), {
      x: Math.round(t.x * MM),
      y: Math.round(t.y * MM),
      rotation: t.rot,
      layer: 1,
    });
    stats.moved++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
  var extraUnplaced = unplaced;
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}
const saved = await eda.pcb_Document.save();
return { impRes, totalComps: comps.length, stats, unplaced: extraUnplaced, saved };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('BAT2 FAILED:', r);
  process.exit(1);
}
console.log('BAT2 OK:', JSON.stringify(r.value, null, 2));
