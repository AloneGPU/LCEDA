import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';
import { routeSyncedPcb } from '../../../../src/lib/livePcbRouting.ts';
import type { EdaProject } from '../../../../src/types/eda.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

// 1. Fix BoardOutline polygon: x=[0..50mm (1969 mil)], y=[0..56mm (2205 mil)] with R=3.0mm (118 mil) rounded corners
const W_MIL = Math.round(50 / 0.0254); // 1969 mil
const H_MIL = Math.round(56 / 0.0254); // 2205 mil
const R_MIL = Math.round(3.0 / 0.0254); // 118 mil
const SEGS = 8; // 8 segments per quarter circle -> 36-vertex smooth rounded outline
const roundedCoords: number[] = [];
const corners: Array<[number, number, number]> = [
  [W_MIL - R_MIL, R_MIL, -Math.PI / 2],          // bottom-right: -90 -> 0 deg
  [W_MIL - R_MIL, H_MIL - R_MIL, 0],             // top-right: 0 -> 90 deg
  [R_MIL, H_MIL - R_MIL, Math.PI / 2],           // top-left: 90 -> 180 deg
  [R_MIL, R_MIL, Math.PI],                       // bottom-left: 180 -> 270 deg
];
for (const [cx, cy, a0] of corners) {
  for (let i = 0; i <= SEGS; i++) {
    const a = a0 + (i / SEGS) * (Math.PI / 2);
    roundedCoords.push(Math.round(cx + R_MIL * Math.cos(a)), Math.round(cy + R_MIL * Math.sin(a)));
  }
}
roundedCoords.push(roundedCoords[0], roundedCoords[1]); // close polygon

const fixOutline = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const oldOutlines = (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11);
const grp = await eda.pcb_Document.beginCommandGroup('修正板框至 +Y 象限并添加 R3mm 圆角');
if (!grp?.groupId) throw Error('no group');
try {
  for (const o of oldOutlines) await eda.pcb_PrimitivePolyline.delete(o.getState_PrimitiveId());
  const poly = eda.pcb_MathPolygon.createPolygon([${roundedCoords[0]}, ${roundedCoords[1]}, 'L', ${roundedCoords.slice(2).join(', ')}]);
  const made = await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);
  if (!made) throw Error('create outline failed');
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}
const saved = await eda.pcb_Document.save();
const check = (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11).map(p => p.getState_Polygon().polygon);
return { saved, count: check.length, polyLen: check[0]?.length, first6: check[0]?.slice(0, 7) };
`;

const fixRes = await invokeScript(fixOutline, { sessionId: SESSION_ID, mutating: true, timeoutMs: 60_000 });
if (!fixRes.ok) {
  console.error('FIX OUTLINE FAILED:', fixRes);
  process.exit(1);
}
console.log('OUTLINE FIXED:', fixRes.value);

// 2. Re-capture live PCB1
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
if (!capResp.ok || !capJson?.project) {
  console.error('CAPTURE FAILED:', capResp.status, capJson);
  process.exit(1);
}
const project = capJson.project as EdaProject;
fs.writeFileSync(path.join(OUT_DIR, 'pre-route-capture.json'), JSON.stringify(project, null, 2), 'utf8');
console.log('CAPTURED:', {
  board: project.board,
  u1: (() => { const f = project.pcb.footprints.find(x => x.designator === 'U1'); return f && [f.x, f.y]; })(),
  j1: (() => { const f = project.pcb.footprints.find(x => x.designator === 'J1'); return f && [f.x, f.y]; })(),
});

// 3. Run local deterministic A* router (ZERO built-in auto-routing!)
const routeRes = await routeSyncedPcb(project, SESSION_ID, PCB_ID, { allowPartial: true });
fs.writeFileSync(path.join(OUT_DIR, 'pcb3-route-result.json'), JSON.stringify(routeRes, null, 2), 'utf8');
console.log('ROUTE RESULT:', JSON.stringify(routeRes, null, 2));
