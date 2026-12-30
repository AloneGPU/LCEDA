import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';

const PLACEMENTS: Record<string, { x: number; y: number; rot: number }> = {
  // Elevated 1.54" IPS ST7789 LCD module
  J2:  { x: 25.0, y: 48.0, rot: 0 },
  // ESP32-S3-WROOM-1-N16R8 rotated 90° CCW so antenna faces -X (x=[0.21..7.70])
  U1:  { x: 16.6, y: 29.0, rot: 90 },

  // Bottom interface & USB protection
  J1:  { x: 25.0, y: 3.8,  rot: 0 },
  R1:  { x: 16.5, y: 4.2,  rot: 0 },
  R2:  { x: 16.5, y: 7.0,  rot: 0 },
  D1:  { x: 21.2, y: 9.6,  rot: 0 },
  R8:  { x: 21.0, y: 13.4, rot: 0 },
  R9:  { x: 24.5, y: 13.4, rot: 0 },
  F1:  { x: 34.0, y: 4.5,  rot: 0 },

  // Bottom-right Buck 5V->3.3V
  C2:  { x: 29.8, y: 10.2, rot: 0 },
  U2:  { x: 30.8, y: 15.2, rot: 0 },
  L1:  { x: 36.8, y: 15.8, rot: 0 },
  C3:  { x: 36.8, y: 21.2, rot: 0 },
  C4:  { x: 30.8, y: 21.2, rot: 0 },
  R12: { x: 27.2, y: 17.8, rot: 90 },
  R13: { x: 27.2, y: 14.2, rot: 90 },

  // Mid-right SC7A20HTR IMU quiet zone
  U3:  { x: 33.8, y: 31.2, rot: 0 },
  C8:  { x: 33.8, y: 34.8, rot: 0 },
  C9:  { x: 37.8, y: 34.2, rot: 90 },
  C10: { x: 37.8, y: 28.4, rot: 90 },
  R10: { x: 29.6, y: 34.4, rot: 0 },
  R11: { x: 29.6, y: 28.4, rot: 0 },

  // Under-header decoupling & MCU pullups/EN
  C13: { x: 18.0, y: 43.4, rot: 0 },
  C14: { x: 22.5, y: 43.4, rot: 0 },
  C5:  { x: 17.5, y: 40.2, rot: 0 },
  C6:  { x: 22.0, y: 40.2, rot: 0 },
  R3:  { x: 27.5, y: 40.5, rot: 0 },
  C7:  { x: 27.5, y: 43.5, rot: 0 },
  R5:  { x: 32.5, y: 40.5, rot: 0 },
  R7:  { x: 32.5, y: 43.5, rot: 0 },

  // Right exposed user-interaction zone (x > 41.0)
  E1:  { x: 45.2, y: 44.5, rot: 0 },
  U4:  { x: 45.2, y: 38.5, rot: 0 },
  C11: { x: 43.0, y: 41.6, rot: 0 },
  C12: { x: 43.0, y: 35.4, rot: 0 },
  SW1: { x: 46.2, y: 27.5, rot: 90 },
  SW2: { x: 46.2, y: 17.5, rot: 90 },

  // Top exposed debug & expansion headers (y > 50.5)
  J4:  { x: 18.0, y: 53.2, rot: 0 },
  J3:  { x: 32.0, y: 53.2, rot: 0 },

  // --- NEW Plan A External Electret Mic Preamp (11 hand-solderable parts) ---
  J5:  { x: 4.2,  y: 13.5, rot: 90 }, // Exposed left edge (x<9.0), easy 2-wire soldering!
  R14: { x: 8.8,  y: 14.5, rot: 0 },  // 2.2k bias
  C16: { x: 8.8,  y: 17.5, rot: 0 },  // 1uF AC coupling
  R15: { x: 12.2, y: 17.5, rot: 0 },  // 2.2k input
  U5:  { x: 13.2, y: 14.4, rot: 0 },  // LMV321 SOT-23-5
  R16: { x: 16.8, y: 17.5, rot: 0 },  // 100k feedback
  C18: { x: 17.2, y: 14.5, rot: 0 },  // 100pF LPF
  C15: { x: 16.8, y: 11.2, rot: 0 },  // 100nF U5 decoupling
  R17: { x: 9.0,  y: 4.8,  rot: 0 },  // 100k VREF top
  R18: { x: 12.6, y: 4.8,  rot: 0 },  // 100k VREF bot
  C17: { x: 10.8, y: 2.2,  rot: 0 },  // 100nF VREF bypass
};

function courtyardOf(des: string, rot: number) {
  const p = PLACEMENTS[des];
  if (des === 'U1') return { x0: p.x - 9.0, x1: p.x + 9.2, y0: p.y - 9.0, y1: p.y + 9.0 };
  if (des === 'J2') return { x0: p.x - 10.4, x1: p.x + 10.4, y0: p.y - 1.4, y1: p.y + 1.4 };
  let hx = 1.6, hy = 1.0;
  if (des === 'J1') { hx = 4.9; hy = 3.5; }
  else if (des === 'J3' || des === 'J4') { hx = 5.3; hy = 1.5; }
  else if (des === 'J5') { hx = 2.8; hy = 1.5; } // 1x2P 2.54mm header
  else if (des === 'SW1' || des === 'SW2') { hx = 3.5; hy = 2.8; }
  else if (des === 'L1') { hx = 2.3; hy = 2.3; }
  else if (des === 'F1') { hx = 2.1; hy = 1.2; }
  else if (des === 'U2' || des === 'U4' || des === 'U5' || des === 'D1') { hx = 1.8; hy = 1.6; }
  else if (des === 'U3') { hx = 1.4; hy = 1.4; }
  else if (des === 'E1') { hx = 1.5; hy = 1.5; }
  else if (/^C(2|3|4|5|9|13)$/.test(des)) { hx = 1.7; hy = 1.1; } // 0805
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
const outOfBoard = boxes.filter((b) => b.x0 < 0.4 || b.x1 > 49.6 || (b.des !== 'J1' && b.y0 < 0.4) || b.y1 > 55.6);
const HOLES = [
  { label: 'M3_BL', x: 4.0, y: 4.0, r: 2.8 },
  { label: 'M3_BR', x: 46.0, y: 4.0, r: 2.8 },
  { label: 'M3_TL', x: 4.0, y: 52.0, r: 2.8 },
  { label: 'M3_TR', x: 46.0, y: 52.0, r: 2.8 },
  { label: 'MH1', x: 11.49, y: 47.51, r: 2.8 },
  { label: 'MH2', x: 38.49, y: 47.51, r: 2.8 },
  { label: 'MH3', x: 11.49, y: 9.79, r: 2.8 },
  { label: 'MH4', x: 38.49, y: 9.79, r: 2.8 },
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
const antHits = boxes.filter((b) => b.des !== 'U1' && Math.min(b.x1, 7.7) > Math.max(b.x0, 0.0) && Math.min(b.y1, 38.5) > Math.max(b.y0, 19.5)).map((b) => b.des);
// Note: J1 (TYPE-C-31-M-12, body height 3.2mm << elevated 11.30mm LCD, opening faces -Y outward) clears LCD vertically by >8mm.
const tallHits = ['J3', 'J4', 'J5', 'SW1', 'SW2', 'E1'].filter((des) => {
  const b = boxes.find((x) => x.des === des)!;
  return Math.min(b.x1, 41.0) > Math.max(b.x0, 9.0) && Math.min(b.y1, 50.50) > Math.max(b.y0, 6.78);
});

console.log('COUNT:', allDes.length, 'COLLISIONS:', collisions.length, collisions);
console.log('OUT_OF_BOARD:', outOfBoard.length, outOfBoard.map((b) => b.des));
console.log('HOLE_HITS:', holeHits.length, holeHits);
console.log('ANT_HITS:', antHits.length, antHits);
console.log('TALL_HITS_UNDER_LCD:', tallHits.length, tallHits);
if (collisions.length || outOfBoard.length || holeHits.length || antHits.length || tallHits.length) {
  console.error('ABORT DUE TO PRE-CHECK FAILURE');
  process.exit(2);
}

// Sync PCB1 -> clear old tracks/vias -> apply 49-part placement
const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const impRes = await eda.pcb_Document.importChanges();
await new Promise(r => setTimeout(r, 1500));

const PLACE = ${JSON.stringify(PLACEMENTS)};
const comps = await eda.pcb_PrimitiveComponent.getAll();
const grp = await eda.pcb_Document.beginCommandGroup('TideBot S3-v2 同步外接咪头并完成49器件布局');
if (!grp?.groupId) throw Error('no group');
let moved = 0, clearedLines = 0, clearedVias = 0;
try {
  for (const l of (await eda.pcb_PrimitiveLine.getAll())) {
    if ([1, 2].includes(l.getState_Layer())) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      clearedLines++;
    }
  }
  for (const v of (await eda.pcb_PrimitiveVia.getAll())) {
    await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
    clearedVias++;
  }
  for (const c of comps) {
    const des = c.getState_Designator();
    const t = PLACE[des];
    if (!t) continue;
    await eda.pcb_PrimitiveComponent.modify(c.getState_PrimitiveId(), {
      x: Math.round(t.x / 0.0254),
      y: Math.round(t.y / 0.0254),
      rotation: t.rot,
      layer: 1,
    });
    moved++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const j2Fp = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2')?.getState_Footprint?.();
const m3Count = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^M3_/.test(String(p.getState_PadNumber() || ''))).length;
const saved = await eda.pcb_Document.save();
return { impRes, totalComps: comps.length, moved, clearedLines, clearedVias, j2FpName: j2Fp?.name, m3Count, saved };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('SYNC & PLACE FAILED:', r);
  process.exit(1);
}
console.log('SYNC & PLACE OK:', JSON.stringify(r.value, null, 2));
