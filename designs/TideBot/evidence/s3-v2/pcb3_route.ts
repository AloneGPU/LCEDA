import fs from 'node:fs';
import path from 'node:path';
import { routeSyncedPcb } from '../../../../src/lib/livePcbRouting.ts';
import type { EdaProject } from '../../../../src/types/eda.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

// 1. Live capture locked to AloneZ/robot PCB1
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
  name: project.name,
  board: project.board,
  schComps: project.schematic.components.length,
  pcbFootprints: project.pcb.footprints.length,
});

// 2. Run our deterministic local router (NO EasyEDA built-in auto-routing!)
const routeRes = await routeSyncedPcb(project, SESSION_ID, PCB_ID, { allowPartial: true });
fs.writeFileSync(path.join(OUT_DIR, 'pcb3-route-result.json'), JSON.stringify(routeRes, null, 2), 'utf8');
console.log('ROUTE RESULT:', JSON.stringify(routeRes, null, 2));
