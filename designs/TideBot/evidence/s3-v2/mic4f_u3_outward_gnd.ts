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

const u3 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'U3');
if (!u3) throw Error('U3 missing');
const cx = u3.getState_X(), cy = u3.getState_Y();

const grp = await eda.pcb_Document.beginCommandGroup('清理U3内部短线与中心孔并移除悬空孤线');
if (!grp?.groupId) throw Error('no group');
let delInnerLines = 0, delInnerVias = 0, delOrphan = false;
try {
  // 1. Delete GND spokes inside 1.5mm (60 mil) of U3 center
  for (const l of (await eda.pcb_PrimitiveLine.getAll())) {
    if (l.getState_Net() !== 'GND' || l.getState_Layer() !== 1) continue;
    const x1 = l.getState_StartX(), y1 = l.getState_StartY();
    const x2 = l.getState_EndX(), y2 = l.getState_EndY();
    if (Math.hypot(x1 - cx, y1 - cy) < 62 && Math.hypot(x2 - cx, y2 - cy) < 62) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      delInnerLines++;
    }
  }
  // 2. Delete GND via inside 0.5mm (20 mil) of U3 center
  for (const v of (await eda.pcb_PrimitiveVia.getAll())) {
    if (v.getState_Net() === 'GND' && Math.hypot(v.getState_X() - cx, v.getState_Y() - cy) < 25) {
      await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
      delInnerVias++;
    }
  }
  // 3. Delete orphan bottom track e27649354181fa88
  const orph = (await eda.pcb_PrimitiveLine.getAll()).find(l => l.getState_PrimitiveId() === 'e27649354181fa88');
  if (orph) {
    delOrphan = await eda.pcb_PrimitiveLine.delete('e27649354181fa88');
  }
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

// Recompute ratlines
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 800));
}
const ratsMid = await eda.pcb_Document.getRatlines();
let outwardStubs = 0;
let outwardVias = 0;

// If any U3 GND pin is still disconnected from Top GND pour, extend strictly OUTWARD (away from LGA-12 body!)
if ((ratsMid?.total || 0) > 0) {
  const u3Pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(u3.getState_PrimitiveId());
  const nonGndLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 1 && l.getState_Net() !== 'GND');
  const distSeg = (px, py, s) => {
    const x1=s.getState_StartX(), y1=s.getState_StartY(), x2=s.getState_EndX(), y2=s.getState_EndY();
    const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
    const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
    return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
  };
  const grp2 = await eda.pcb_Document.beginCommandGroup('U3 GND 引脚严格向外接铺铜');
  try {
    for (const p of u3Pins) {
      const pn = String(p.getState_PadNumber());
      if (!['1', '4', '8', '9'].includes(pn)) continue;
      const sx = p.getState_X(), sy = p.getState_Y();
      const dx = sx - cx, dy = sy - cy;
      // Outward axis perpendicular to nearest LGA-12 edge
      let ux = 0, uy = 0;
      if (Math.abs(dy) >= Math.abs(dx)) uy = dy >= 0 ? 1 : -1;
      else ux = dx >= 0 ? 1 : -1;
      const ex = sx + ux * 18, ey = sy + uy * 18; // 0.46 mm outward
      const safe = nonGndLines.every(s => distSeg(ex, ey, s) > 10);
      if (safe) {
        if (await eda.pcb_PrimitiveLine.create('GND', 1, sx, sy, ex, ey, 5, false)) outwardStubs++;
      } else {
        // Fallback: try even longer outward escape (0.85mm) to reach open pour
        const ex2 = sx + ux * 34, ey2 = sy + uy * 34;
        if (await eda.pcb_PrimitiveLine.create('GND', 1, sx, sy, ex2, ey2, 5, false)) outwardStubs++;
      }
    }
    await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
    await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
    await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
    await eda.pcb_Document.commitCommandGroup(grp2.groupId);
  } catch (e) {
    await eda.pcb_Document.rollbackCommandGroup(grp2.groupId);
    throw e;
  }
  await eda.pcb_Document.startCalculatingRatline();
  await new Promise(r => setTimeout(r, 2500));
  for (let i = 0; i < 20; i++) {
    const s = await eda.pcb_Document.getCalculatingRatlineStatus();
    if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
    await new Promise(r => setTimeout(r, 800));
  }
}

const saved = await eda.pcb_Document.save();
const ratsFinal = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const j2Pid = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz').map(v => ({
  xMm: Number(((v.position?.x || 0) * 0.0254).toFixed(2)),
  yMm: Number(((v.position?.y || 0) * 0.0254).toFixed(2)),
  o1t: v.obj1Type, o2t: v.obj2Type,
  distMm: Number(((v.minDistance || 0) * 0.0254).toFixed(3)),
  clrMm: Number(((v.clearance || 0) * 0.0254).toFixed(3)),
}));
const noConn = list.filter(v => v.errorType === 'No Connection');
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  delInnerLines, delInnerVias, delOrphan, midRatlines: ratsMid?.total,
  outwardStubs, outwardVias, saved, totalLines, totalVias,
  ratlines: ratsFinal?.total ?? null,
  ratsItems: ratsFinal?.items || [],
  drcCount: list.length,
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe,
  noConnCount: noConn.length,
  noConn,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
if (!r.ok) {
  console.error('MIC4F FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));
