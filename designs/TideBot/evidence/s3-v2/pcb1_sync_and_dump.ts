import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const OUT = path.resolve('designs/TideBot/evidence/s3-v2/pcb-footprints-raw.json');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') throw Error('SAFETY ABORT: wrong project');

const PCB_ID = 'd5189daa2e8f9f1c';
const tab = await eda.dmt_EditorControl.openDocument(PCB_ID);
await eda.dmt_EditorControl.waitForDocumentReady(tab || PCB_ID, 15000);
const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (active?.uuid !== PCB_ID) throw Error('Failed to activate PCB1');

const preComps = await eda.pcb_PrimitiveComponent.getAll();
const preOutlines = (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11);

// Sync schematic -> PCB using official importChanges
let importResult = null;
if (typeof eda.pcb_Document.importChanges === 'function') {
  importResult = await eda.pcb_Document.importChanges();
} else {
  return {
    ok: false,
    reason: 'no importChanges',
    docMethods: Object.getOwnPropertyNames(Object.getPrototypeOf(eda.pcb_Document)),
  };
}
await new Promise(r => setTimeout(r, 1500));

// Create 50 x 56 mm rectangular BoardOutline on layer 11 if none exists
const curOutlines = (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11);
let createdOutline = false;
const W_MIL = Math.round(50 / 0.0254); // 1969 mil = 50.0126 mm
const H_MIL = Math.round(56 / 0.0254); // 2205 mil = 56.007 mm
if (curOutlines.length === 0) {
  const poly = eda.pcb_MathPolygon.createPolygon(['R', 0, 0, W_MIL, H_MIL, 0, 0]);
  const line = await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);
  createdOutline = Boolean(line);
}

const comps = await eda.pcb_PrimitiveComponent.getAll();
const rows = [];
for (const c of comps) {
  const pid = c.getState_PrimitiveId();
  const des = c.getState_Designator();
  const x = c.getState_X();
  const y = c.getState_Y();
  const rot = c.getState_Rotation();
  const layer = c.getState_Layer();
  const pinsRaw = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid).catch(() => []);
  const pins = (pinsRaw || []).map(p => ({
    num: String(p.getState_PadNumber()),
    net: p.getState_Net() || '',
    x: Number(p.getState_X()),
    y: Number(p.getState_Y()),
  }));
  const xs = pins.map(p => p.x);
  const ys = pins.map(p => p.y);
  rows.push({
    pid,
    des,
    name: typeof c.getState_Name === 'function' ? c.getState_Name() : '',
    footprint: typeof c.getState_FootprintName === 'function' ? c.getState_FootprintName() : '',
    x, y, rot, layer,
    pinCount: pins.length,
    bboxRelMm: pins.length ? {
      minX: Number(((Math.min(...xs) - x) * 0.0254).toFixed(2)),
      maxX: Number(((Math.max(...xs) - x) * 0.0254).toFixed(2)),
      minY: Number(((Math.min(...ys) - y) * 0.0254).toFixed(2)),
      maxY: Number(((Math.max(...ys) - y) * 0.0254).toFixed(2)),
    } : null,
    pins,
  });
}

const saved = await eda.pcb_Document.save();
return {
  ok: true,
  preCompCount: preComps.length,
  preOutlineCount: preOutlines.length,
  importResult,
  createdOutline,
  outlineMil: [W_MIL, H_MIL],
  compCount: rows.length,
  saved,
  rows,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok || !r.value?.ok) {
  console.error('STEP 1 FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(OUT, JSON.stringify(r.value, null, 2), 'utf8');
console.log('STEP 1 OK:', {
  preCompCount: r.value.preCompCount,
  importResult: r.value.importResult,
  createdOutline: r.value.createdOutline,
  outlineMil: r.value.outlineMil,
  compCount: r.value.compCount,
  saved: r.value.saved,
});
for (const row of r.value.rows.sort((a: { des: string }, b: { des: string }) => a.des.localeCompare(b.des))) {
  console.log(`  ${row.des.padEnd(5)} pins=${String(row.pinCount).padStart(2)} rot=${String(row.rot).padStart(3)} relMm=${JSON.stringify(row.bboxRelMm)} ${row.name}`);
}
