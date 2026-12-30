import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const RAW = JSON.parse(fs.readFileSync(path.resolve('designs/TideBot/evidence/s3-v2/pcb-footprints-raw.json'), 'utf8'));

// Target placement (mm, origin = board bottom-left (0,0), board = 50 x 56 mm, R=3.0mm rounded corners)
// J2 (LCD-1.54-IPS-ST7789_32x43.72_8P) centered at (25.0, 48.0):
//   LCD PCB shadow: x=[9.0, 41.0], y=[6.78, 50.50]
//   LCD AA 27.72x27.72: centered at x=25.0, y=[14.28, 42.00]
//   LCD 4x Phi3.50mm NPTH: (11.5, 47.5), (38.5, 47.5), (11.5, 9.78), (38.5, 9.78)
//   Mainboard 4x M3 (3.2mm) NPTH: (4, 4), (46, 4), (4, 52), (46, 52)
//   U1 at (16.6, 29.0) rot=90 -> antenna tip x=0.21mm, antenna x=[0.21..7.70] (FULLY OUTSIDE LCD shadow x=9.0!)
const PLACEMENTS: Record<string, { x: number; y: number; rot: number }> = {
  // Elevated 1.54" IPS ST7789 LCD module (pins along y=48.0, body extends downward to y=6.78)
  J2:  { x: 25.0, y: 48.0, rot: 0 },

  // ESP32-S3-WROOM-1-N16R8 rotated 90° CCW so antenna faces -X (x=[0.21..7.70], 1.3mm clear of LCD x=9.0!)
  U1:  { x: 16.6, y: 29.0, rot: 90 },

  // Bottom interface & USB protection (clear of LCD/MH3/MH4)
  J1:  { x: 25.0, y: 3.2,  rot: 0 },
  R1:  { x: 16.5, y: 4.2,  rot: 0 },
  R2:  { x: 16.5, y: 7.0,  rot: 0 },
  D1:  { x: 21.2, y: 9.2,  rot: 0 },
  R8:  { x: 21.0, y: 13.4, rot: 0 },
  R9:  { x: 24.5, y: 13.4, rot: 0 },
  F1:  { x: 32.2, y: 4.5,  rot: 0 },

  // Bottom-right Buck 5V->3.3V (low-profile SMD <= 2.0mm under LCD, clear of MH4(38.5, 9.78))
  C2:  { x: 29.8, y: 10.2, rot: 0 },
  U2:  { x: 30.8, y: 15.2, rot: 0 },
  L1:  { x: 36.8, y: 15.8, rot: 0 },
  C3:  { x: 36.8, y: 21.2, rot: 0 },
  C4:  { x: 30.8, y: 21.2, rot: 0 },
  R12: { x: 27.2, y: 17.8, rot: 90 },
  R13: { x: 27.2, y: 14.2, rot: 90 },

  // Mid-right SC7A20HTR IMU quiet zone (low-profile SMD <= 1.0mm under LCD)
  U3:  { x: 33.8, y: 31.2, rot: 0 },
  C8:  { x: 33.8, y: 34.8, rot: 0 },
  C9:  { x: 37.8, y: 34.2, rot: 90 },
  C10: { x: 37.8, y: 28.4, rot: 90 },
  R10: { x: 29.6, y: 34.4, rot: 0 },
  R11: { x: 29.6, y: 28.4, rot: 0 },

  // Under-header decoupling & MCU pullups/EN (low-profile SMD under LCD, clear of J2 pads y=48.0 & MH1/MH2)
  C13: { x: 18.0, y: 43.4, rot: 0 },
  C14: { x: 22.5, y: 43.4, rot: 0 },
  C5:  { x: 17.5, y: 40.2, rot: 0 },
  C6:  { x: 22.0, y: 40.2, rot: 0 },
  R3:  { x: 27.5, y: 40.5, rot: 0 },
  C7:  { x: 27.5, y: 43.5, rot: 0 },
  R5:  { x: 32.5, y: 40.5, rot: 0 },
  R7:  { x: 32.5, y: 43.5, rot: 0 },

  // Right exposed user-interaction zone (x > 41.0, OUTSIDE LCD shadow!)
  E1:  { x: 45.2, y: 44.5, rot: 0 },
  U4:  { x: 45.2, y: 38.5, rot: 0 },
  C11: { x: 43.0, y: 41.6, rot: 0 },
  C12: { x: 43.0, y: 35.4, rot: 0 },
  SW1: { x: 46.2, y: 27.5, rot: 90 },
  SW2: { x: 46.2, y: 17.5, rot: 90 },

  // Top exposed debug & expansion headers (y > 50.5, OUTSIDE LCD shadow, clear of M3 corners!)
  J4:  { x: 18.0, y: 53.2, rot: 0 },
  J3:  { x: 32.0, y: 53.2, rot: 0 },
};

// Local half-extents (mm) conservatively enclosing real pad bboxes + body
function courtyardOf(des: string, rot: number): { x0: number; x1: number; y0: number; y1: number } {
  const p = PLACEMENTS[des];
  if (des === 'U1') {
    // At rot=90 CCW: relative X=[-16.39, +9.14], relative Y=[-9.00, +9.02] (shielded body X=[-8.90, +9.14])
    if (rot === 90) return { x0: p.x - 9.0, x1: p.x + 9.2, y0: p.y - 9.0, y1: p.y + 9.0 };
    return { x0: p.x - 9.3, x1: p.x + 9.3, y0: p.y - 9.5, y1: p.y + 9.5 };
  }
  if (des === 'J2') {
    // Only collide physically on PCB with the 1x8P header row (y=48.0 +/- 1.4mm, x=25.0 +/- 10.4mm)!
    // Elevated module shadow [9.0..41.0, 6.78..50.50] is checked separately against tall/interactive parts.
    return { x0: p.x - 10.4, x1: p.x + 10.4, y0: p.y - 1.4, y1: p.y + 1.4 };
  }
  let hx = 1.6, hy = 1.0;
  if (des === 'J1') { hx = 4.9; hy = 3.5; }
  else if (des === 'J3' || des === 'J4') { hx = 5.3; hy = 1.5; }
  else if (des === 'SW1' || des === 'SW2') { hx = 3.5; hy = 2.8; }
  else if (des === 'L1') { hx = 2.3; hy = 2.3; }
  else if (des === 'F1') { hx = 2.1; hy = 1.2; }
  else if (des === 'U2' || des === 'U4' || des === 'D1') { hx = 1.8; hy = 1.7; }
  else if (des === 'U3') { hx = 1.4; hy = 1.4; }
  else if (des === 'E1') { hx = 1.5; hy = 1.5; }
  else if (/^C(2|3|4|5|9|13)$/.test(des)) { hx = 1.7; hy = 1.1; } // 0805
  else { hx = 1.4; hy = 0.85; } // 0603
  const r = ((rot % 180) + 180) % 180;
  if (r === 90) [hx, hy] = [hy, hx];
  return { x0: p.x - hx, x1: p.x + hx, y0: p.y - hy, y1: p.y + hy };
}

const allDes = RAW.rows.map((r: { des: string }) => r.des);
const missing = allDes.filter((d: string) => !PLACEMENTS[d]);
if (missing.length) {
  console.error('MISSING PLACEMENT FOR:', missing);
  process.exit(1);
}

const boxes = allDes.map((des: string) => ({ des, ...courtyardOf(des, PLACEMENTS[des].rot) }));
const collisions: string[] = [];
for (let i = 0; i < boxes.length; i++) {
  for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (ox > 0 && oy > 0) {
      collisions.push(`${a.des} <-> ${b.des} (${ox.toFixed(2)}x${oy.toFixed(2)}mm)`);
    }
  }
}

const outOfBoard = boxes.filter(
  (b) => b.x0 < 0.4 || b.x1 > 49.6 || (b.des !== 'J1' && b.y0 < 0.4) || b.y1 > 55.6
);

// Check ALL 8 mounting holes (4x mainboard M3 + 4x LCD Phi3.50mm)
const HOLES: Array<{ label: string; x: number; y: number; r: number }> = [
  { label: 'M3_BL', x: 4.0,  y: 4.0,   r: 2.8 },
  { label: 'M3_BR', x: 46.0, y: 4.0,   r: 2.8 },
  { label: 'M3_TL', x: 4.0,  y: 52.0,  r: 2.8 },
  { label: 'M3_TR', x: 46.0, y: 52.0,  r: 2.8 },
  { label: 'MH1',   x: 11.5, y: 47.5,  r: 2.8 },
  { label: 'MH2',   x: 38.5, y: 47.5,  r: 2.8 },
  { label: 'MH3',   x: 11.5, y: 9.78,  r: 2.8 },
  { label: 'MH4',   x: 38.5, y: 9.78,  r: 2.8 },
];
const holeHits: string[] = [];
for (const b of boxes) {
  for (const h of HOLES) {
    if (b.des === 'J2' && h.label.startsWith('MH')) continue; // J2 owns MH1..MH4 (already checked clear of Pin1..8)
    const cx = Math.max(b.x0, Math.min(h.x, b.x1));
    const cy = Math.max(b.y0, Math.min(h.y, b.y1));
    if (Math.hypot(cx - h.x, cy - h.y) < h.r) {
      holeHits.push(`${b.des} near ${h.label}(${h.x},${h.y}) d=${Math.hypot(cx - h.x, cy - h.y).toFixed(2)}mm`);
    }
  }
}

// Check U1 left antenna zone [0..7.7, 19.5..38.5]
const antHits: string[] = [];
for (const b of boxes) {
  if (b.des === 'U1') continue;
  const ox = Math.min(b.x1, 7.7) - Math.max(b.x0, 0.0);
  const oy = Math.min(b.y1, 38.5) - Math.max(b.y0, 19.5);
  if (ox > 0 && oy > 0) antHits.push(b.des);
}

// Check tall/interactive parts strictly outside LCD shadow [9.0..41.0, 6.78..50.50]
const tallHits: string[] = [];
for (const des of ['J1', 'J3', 'J4', 'SW1', 'SW2', 'E1']) {
  const b = boxes.find((x) => x.des === des)!;
  const ox = Math.min(b.x1, 41.0) - Math.max(b.x0, 9.0);
  const oy = Math.min(b.y1, 50.50) - Math.max(b.y0, 6.78);
  if (ox > 0 && oy > 0) tallHits.push(`${des} (${ox.toFixed(2)}x${oy.toFixed(2)}mm)`);
}

console.log('COLLISIONS:', collisions.length, collisions);
console.log('OUT_OF_BOARD:', outOfBoard.length, outOfBoard.map((b) => `${b.des} [${b.x0.toFixed(1)}..${b.x1.toFixed(1)}, ${b.y0.toFixed(1)}..${b.y1.toFixed(1)}]`));
console.log('HOLE_HITS:', holeHits.length, holeHits);
console.log('ANT_HITS:', antHits.length, antHits);
console.log('TALL_HITS_UNDER_LCD:', tallHits.length, tallHits);

if (collisions.length || outOfBoard.length || holeHits.length || antHits.length || tallHits.length) {
  console.error('ABORTING PLACEMENT DUE TO PRE-CHECK FAILURE');
  process.exit(2);
}

// Apply placement + 4x mainboard M3 NPTH mounting holes (3.2mm = 126 mil) inside beginCommandGroup
const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== '${PCB_ID}') throw Error('wrong pcb');

const PLACE = ${JSON.stringify(PLACEMENTS)};
const comps = await eda.pcb_PrimitiveComponent.getAll();
const grp = await eda.pcb_Document.beginCommandGroup('TideBot S3-v2 适配1.54寸屏布局与M3孔');
if (!grp?.groupId) throw Error('no command group');
let moved = 0;
let m3Created = [];
try {
  for (const c of comps) {
    const des = c.getState_Designator();
    const t = PLACE[des];
    if (!t) continue;
    const ok = await eda.pcb_PrimitiveComponent.modify(c.getState_PrimitiveId(), {
      x: Math.round(t.x / 0.0254),
      y: Math.round(t.y / 0.0254),
      rotation: t.rot,
      layer: 1,
    });
    if (!ok) throw Error('modify failed for ' + des);
    moved++;
  }
  // Remove any previously added standalone M3_1..M3_4 NPTH pads before creating fresh ones
  const existingPads = await eda.pcb_PrimitivePad.getAll();
  for (const p of existingPads) {
    const pn = String(p.getState_PadNumber() || '');
    if (/^M3_/.test(pn)) await eda.pcb_PrimitivePad.delete(p.getState_PrimitiveId());
  }
  // 4x M3 (3.2mm = 126 mil) NPTH mounting holes at rounded corners
  const m3Coords = [
    ['M3_BL', 4, 4],
    ['M3_BR', 46, 4],
    ['M3_TL', 4, 52],
    ['M3_TR', 46, 52],
  ];
  for (const [label, xm, ym] of m3Coords) {
    const p = await eda.pcb_PrimitivePad.create(
      12, label,
      Math.round(xm / 0.0254), Math.round(ym / 0.0254),
      0, ['ELLIPSE', 126, 126], '', ['ROUND', 126], 0, 0, 0, false
    );
    if (!p) throw Error('M3 pad create failed: ' + label);
    m3Created.push({ label, xm, ym, plated: p.getState_Metallization?.() });
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

// Verify U1 antenna orientation live on PCB1 (pin 1/40 must sit at x ~ 7.7mm, pin 15..26 at x ~ 25.5mm)
const u1Live = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'U1');
const u1Pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(u1Live.getState_PrimitiveId());
const u1Check = ['1', '40', '15', '26'].map(n => {
  const p = u1Pins.find(x => String(x.getState_PadNumber()) === n);
  return p ? { n, xMm: Number((p.getState_X() * 0.0254).toFixed(2)), yMm: Number((p.getState_Y() * 0.0254).toFixed(2)) } : null;
});

const j2Live = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
const j2Pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(j2Live.getState_PrimitiveId());
const j2Check = j2Pins.map(p => ({ n: p.getState_PadNumber(), net: p.getState_Net(), xMm: Number((p.getState_X() * 0.0254).toFixed(2)), yMm: Number((p.getState_Y() * 0.0254).toFixed(2)) }));

const saved = await eda.pcb_Document.save();
return { moved, m3Created, u1Check, j2Check, saved };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('PLACEMENT FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
console.log('PLACEMENT APPLIED:', JSON.stringify(r.value, null, 2));
