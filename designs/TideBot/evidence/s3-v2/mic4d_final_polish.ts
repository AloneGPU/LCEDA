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

const MM = 1 / 0.0254;
const grp = await eda.pcb_Document.beginCommandGroup('放大11过孔至12/20mil并消除U3旁2处飞线与间距');
if (!grp?.groupId) throw Error('no group');
let resizedVias = 0, removedBadU3Vias = 0, addedU3Gnd = 0;
try {
  // 1. Delete the 2 vias grazing U3 pads & enlarge all 10/18mil vias to 12/20mil
  const vias = await eda.pcb_PrimitiveVia.getAll();
  for (const v of vias) {
    const pid = v.getState_PrimitiveId();
    const xMm = v.getState_X() * 0.0254, yMm = v.getState_Y() * 0.0254;
    const h = Number(v.getState_HoleDiameter?.() || 12);
    const d = Number(v.getState_Diameter?.() || 20);
    if (h < 11.9 || d < 19.9) {
      // Remove the 2 vias sitting inside U3's tight pin row
      if ((Math.hypot(xMm - 34.78, yMm - 31.44) < 0.8) || (Math.hypot(xMm - 32.83, yMm - 30.94) < 0.8)) {
        await eda.pcb_PrimitiveVia.delete(pid);
        removedBadU3Vias++;
      } else {
        await eda.pcb_PrimitiveVia.modify(pid, { holeDiameter: 12, diameter: 20 });
        resizedVias++;
      }
    }
  }

  // 2. Connect U3's remaining GND pads cleanly using short 6mil (0.15mm) copper bridges INSIDE U3's own body (zero overlap with side pads!)
  const u3 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'U3');
  if (u3) {
    const pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(u3.getState_PrimitiveId());
    const byNum = {};
    for (const p of pins) byNum[String(p.getState_PadNumber())] = { x: p.getState_X(), y: p.getState_Y(), net: p.getState_Net() };
    const cx = u3.getState_X(), cy = u3.getState_Y();
    // Tie every U3 GND pad to U3 center (exposed quiet center under LGA-12!) with 6mil GND spokes
    for (const gn of ['1', '4', '8', '9']) {
      if (byNum[gn]?.net === 'GND') {
        if (await eda.pcb_PrimitiveLine.create('GND', 1, byNum[gn].x, byNum[gn].y, cx, cy, 6, false)) {
          addedU3Gnd++;
        }
      }
    }
    // Check if U3 center already has a GND via within 30 mil; if not, place one 12/20mil via right at U3 center (optional fallback)
    const curVias = await eda.pcb_PrimitiveVia.getAll();
    const hasNear = curVias.some(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X() - cx, v.getState_Y() - cy) < 55);
    if (!hasNear) {
      await eda.pcb_PrimitiveVia.create('GND', cx, cy, 12, 20);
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
const safe = list.filter(v => v.ruleName === 'copperThickness1oz').map(v => ({
  xMm: Number(((v.position?.x || 0) * 0.0254).toFixed(2)),
  yMm: Number(((v.position?.y || 0) * 0.0254).toFixed(2)),
  o1t: v.obj1Type, o2t: v.obj2Type,
  distMm: Number(((v.minDistance || 0) * 0.0254).toFixed(3)),
  clrMm: Number(((v.clearance || 0) * 0.0254).toFixed(3)),
}));
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  resizedVias, removedBadU3Vias, addedU3Gnd,
  saved, totalLines, totalVias,
  ratlines: ratsFinal?.total ?? null,
  ratsItems: ratsFinal?.items || [],
  drcCount: list.length,
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  otherNonJ2: otherNonJ2.slice(0, 10),
  safeCount: safe.length,
  safe,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
if (!r.ok) {
  console.error('MIC4D FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));
