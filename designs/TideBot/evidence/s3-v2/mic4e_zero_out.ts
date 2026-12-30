import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const grp = await eda.pcb_Document.beginCommandGroup('清零最后2处孔重叠与2处U3斜线擦边');
if (!grp?.groupId) throw Error('no group');
let delJ1Vias = 0, fixedU3Spokes = 0;
try {
  // 1. Delete the 2 GND vias accidentally dropped inside J1's TH mounting slots
  for (const vid of ['8b4ec17816e25cfa', '4b54469254d1d33a']) {
    if (await eda.pcb_PrimitiveVia.delete(vid).catch(() => false)) delJ1Vias++;
  }

  // 2. Replace the 4 diagonal 6mil spokes inside U3 with crisp 5mil orthogonal Manhattan spokes!
  const u3 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'U3');
  if (u3) {
    const cx = u3.getState_X(), cy = u3.getState_Y();
    const lines = await eda.pcb_PrimitiveLine.getAll();
    for (const l of lines) {
      if (l.getState_Net() !== 'GND' || l.getState_Layer() !== 1) continue;
      const dx = Math.abs(l.getState_EndX() - cx), dy = Math.abs(l.getState_EndY() - cy);
      if (dx < 2 && dy < 2) {
        const sx = l.getState_StartX(), sy = l.getState_StartY();
        await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
        // L-route: enter U3 center cleanly along X or Y axis (away from corner pins!)
        if (Math.abs(sx - cx) > Math.abs(sy - cy)) {
          await eda.pcb_PrimitiveLine.create('GND', 1, sx, sy, sx, cy, 5, false);
          await eda.pcb_PrimitiveLine.create('GND', 1, sx, cy, cx, cy, 5, false);
        } else {
          await eda.pcb_PrimitiveLine.create('GND', 1, sx, sy, cx, sy, 5, false);
          await eda.pcb_PrimitiveLine.create('GND', 1, cx, sy, cx, cy, 5, false);
        }
        fixedU3Spokes++;
      }
    }
  }

  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 3000));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 800));
}
const ratsFinal = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const j2 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
const j2Pid = j2?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz');
const noConn = list.filter(v => v.errorType === 'No Connection');
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  delJ1Vias, fixedU3Spokes, saved,
  totalLines, totalVias,
  ratlines: ratsFinal?.total ?? null,
  drcCount: list.length,
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  noConnCount: noConn.length,
  noConnSample: noConn.slice(0, 5),
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
if (!r.ok) {
  console.error('MIC4E FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));
