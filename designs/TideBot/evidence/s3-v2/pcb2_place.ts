import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PCB_ID = 'd5189daa2e8f9f1c';
const RAW = JSON.parse(fs.readFileSync(path.resolve('designs/TideBot/evidence/s3-v2/pcb-footprints-raw.json'), 'utf8'));

// Target placement (mm, origin = board bottom-left (0,0), board = 50 x 56 mm)
const PLACEMENTS: Record<string, { x: number; y: number; rot: number }> = {
  // Top: ESP32-S3-WROOM-1-N16R8 (antenna points +Y flush to top edge y=56)
  U1:  { x: 20.0, y: 39.8, rot: 0 },

  // Top-right: Touch electrode & TTP223
  E1:  { x: 42.5, y: 45.0, rot: 0 },
  U4:  { x: 37.5, y: 45.0, rot: 0 },
  C11: { x: 41.2, y: 40.5, rot: 0 },
  C12: { x: 36.2, y: 40.5, rot: 0 },

  // Upper-left: MCU decoupling & EN RC
  C5:  { x: 7.4,  y: 47.0, rot: 90 },
  C6:  { x: 7.4,  y: 42.2, rot: 90 },
  R3:  { x: 7.4,  y: 37.6, rot: 0 },
  C7:  { x: 7.4,  y: 34.4, rot: 0 },

  // Left edge: RST / BOOT tactile buttons
  SW1: { x: 5.0,  y: 26.5, rot: 90 },
  SW2: { x: 5.0,  y: 16.5, rot: 90 },

  // Mid-upper: Display 8P header (faces U1 bottom SPI pins) + decoupling right beside J2-1/2
  J2:  { x: 22.0, y: 23.8, rot: 0 },
  C13: { x: 13.0, y: 20.2, rot: 0 },
  C14: { x: 17.6, y: 20.2, rot: 0 },

  // MCU right-side pullups & extension headers
  R5:  { x: 33.4, y: 34.2, rot: 90 },
  R7:  { x: 36.8, y: 34.2, rot: 90 },
  J4:  { x: 46.2, y: 34.0, rot: 90 },
  J3:  { x: 46.2, y: 21.0, rot: 90 },

  // Mid-right quiet zone: SC7A20HTR IMU + decoupling + I2C pullups
  U3:  { x: 38.2, y: 23.6, rot: 0 },
  C8:  { x: 38.2, y: 27.2, rot: 0 },
  C9:  { x: 42.2, y: 26.8, rot: 90 },
  C10: { x: 42.2, y: 21.2, rot: 90 },
  R10: { x: 34.2, y: 27.6, rot: 0 },
  R11: { x: 34.2, y: 20.6, rot: 0 },

  // Bottom-left/center: USB-C + CC + ESD + 22R series resistors
  J1:  { x: 18.5, y: 3.6,  rot: 0 },
  R1:  { x: 12.2, y: 6.4,  rot: 90 },
  R2:  { x: 12.2, y: 10.6, rot: 90 },
  D1:  { x: 17.5, y: 11.4, rot: 0 },
  R8:  { x: 15.8, y: 16.0, rot: 90 },
  R9:  { x: 19.6, y: 16.0, rot: 90 },

  // Bottom-right: 5V -> 3.3V Buck (SY8089AAAC + SWPA4020 2.2uH + FB divider)
  F1:  { x: 26.5, y: 6.2,  rot: 0 },
  C2:  { x: 26.5, y: 10.6, rot: 0 },
  U2:  { x: 32.0, y: 10.8, rot: 0 },
  L1:  { x: 39.2, y: 11.2, rot: 0 },
  C3:  { x: 39.0, y: 16.2, rot: 0 },
  C4:  { x: 33.4, y: 16.2, rot: 0 },
  R12: { x: 31.6, y: 6.0,  rot: 0 },
  R13: { x: 37.2, y: 6.0,  rot: 0 },
};

// Local body half-extents (mm) conservatively enclosing real pad bboxes + silk body
function courtyardOf(des: string, rot: number): { hx: number; hy: number } {
  let hx = 1.6, hy = 1.0;
  if (des === 'U1') { hx = 9.3; hy = 9.5; }
  else if (des === 'J1') { hx = 4.9; hy = 3.5; }
  else if (des === 'J2') { hx = 10.4; hy = 1.5; }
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
  return r === 90 ? { hx: hy, hy: hx } : { hx, hy };
}

// Programmatic collision & boundary pre-check
const allDes = RAW.rows.map((r: { des: string }) => r.des);
const missing = allDes.filter((d: string) => !PLACEMENTS[d]);
if (missing.length) {
  console.error('MISSING PLACEMENT FOR:', missing);
  process.exit(1);
}

const boxes = allDes.map((des: string) => {
  const p = PLACEMENTS[des];
  const { hx, hy } = courtyardOf(des, p.rot);
  return { des, x0: p.x - hx, x1: p.x + hx, y0: p.y - hy, y1: p.y + hy };
});

const collisions: string[] = [];
for (let i = 0; i < boxes.length; i++) {
  for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (ox > 0 && oy > 0) {
      collisions.push(`${a.des} <-> ${b.des} (overlap ${ox.toFixed(2)}x${oy.toFixed(2)}mm)`);
    }
  }
}

const outOfBoard = boxes.filter(
  (b: { des: string; x0: number; x1: number; y0: number; y1: number }) =>
    b.x0 < 0.4 || b.x1 > 49.6 || (b.des !== 'J1' && b.y0 < 0.4) || b.y1 > 55.6
);

// Check M3 mounting holes (r = 3.0mm at 4 corners)
const holes = [[4, 4], [46, 4], [4, 52], [46, 52]];
const holeHits: string[] = [];
for (const b of boxes) {
  for (const [hx, hy] of holes) {
    const cx = Math.max(b.x0, Math.min(hx, b.x1));
    const cy = Math.max(b.y0, Math.min(hy, b.y1));
    if (Math.hypot(cx - hx, cy - hy) < 2.8) {
      holeHits.push(`${b.des} near M3(${hx},${hy})`);
    }
  }
}

console.log('COLLISIONS:', collisions.length, collisions);
console.log('OUT_OF_BOARD:', outOfBoard.length, outOfBoard.map((b: { des: string }) => b.des));
console.log('HOLE_HITS:', holeHits.length, holeHits);

if (collisions.length || outOfBoard.length || holeHits.length) {
  console.error('ABORTING PLACEMENT DUE TO PRE-CHECK FAILURE');
  process.exit(2);
}

// Push placement to EasyEDA Pro inside beginCommandGroup / commitCommandGroup
const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') throw Error('wrong project');
const PCB_ID = '${PCB_ID}';
const tab = await eda.dmt_EditorControl.openDocument(PCB_ID);
await eda.dmt_EditorControl.waitForDocumentReady(tab || PCB_ID, 15000);
if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== PCB_ID) throw Error('wrong pcb');

const PLACE = ${JSON.stringify(PLACEMENTS)};
const comps = await eda.pcb_PrimitiveComponent.getAll();
const grp = await eda.pcb_Document.beginCommandGroup('TideBot S3-v2 分区布局');
if (!grp?.groupId) throw Error('no command group');
let moved = 0;
try {
  for (const c of comps) {
    const des = c.getState_Designator();
    const t = PLACE[des];
    if (!t) continue;
    const pid = c.getState_PrimitiveId();
    const ok = await eda.pcb_PrimitiveComponent.modify(pid, {
      x: Math.round(t.x / 0.0254),
      y: Math.round(t.y / 0.0254),
      rotation: t.rot,
      layer: 1,
    });
    if (!ok) throw Error('modify failed for ' + des);
    moved++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}
const saved = await eda.pcb_Document.save();
return { moved, saved };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('PLACEMENT FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
console.log('PLACEMENT APPLIED:', r.value);
