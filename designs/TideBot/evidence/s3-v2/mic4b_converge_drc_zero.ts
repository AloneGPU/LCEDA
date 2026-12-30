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
const drc0 = await eda.pcb_Drc.checkDetailed();
const list0 = Array.isArray(drc0) ? drc0 : (drc0?.violations || drc0?.items || []);
const safe0 = list0.filter(v => v.ruleName === 'copperThickness1oz');

const rats0 = await eda.pcb_Document.getRatlines();
const grp = await eda.pcb_Document.beginCommandGroup('收敛最后2处孔距与GND短飞线');
if (!grp?.groupId) throw Error('no group');
let fixedHoleTracks = 0, addedGndStubs = 0, addedGndVias = 0;
try {
  // 1. Nudge the track segments grazing MH1 (11.49, 47.51) outward by 0.45mm away from MH1 center
  const mh1x = 11.49 * MM, mh1y = 47.51 * MM;
  const allLines = await eda.pcb_PrimitiveLine.getAll();
  const seen = new Set();
  for (const v of safe0) {
    const tid = v.obj1Type === 'Track' ? v.obj1 : (v.obj2Type === 'Track' ? v.obj2 : null);
    if (!tid || seen.has(tid)) continue;
    seen.add(tid);
    const l = allLines.find(x => x.getState_PrimitiveId() === tid);
    if (!l) continue;
    const x1 = l.getState_StartX(), y1 = l.getState_StartY();
    const x2 = l.getState_EndX(), y2 = l.getState_EndY();
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const dx = mx - mh1x, dy = my - mh1y, d = Math.hypot(dx, dy) || 1;
    const push = 0.45 * MM;
    const nx = dx / d * push, ny = dy / d * push;
    await eda.pcb_PrimitiveLine.modify(tid, {
      startX: x1 + nx, startY: y1 + ny,
      endX: x2 + nx, endY: y2 + ny,
    });
    fixedHoleTracks++;
  }

  // 2. Connect every remaining short GND ratline directly on Top (layer 1) or via Bottom GND plane!
  const rats = rats0?.items || [];
  for (const rt of rats) {
    if (rt.net !== 'GND') continue;
    const x1 = rt.start.x, y1 = rt.start.y;
    const x2 = rt.end.x, y2 = rt.end.y;
    // Try direct GND trace on TOP (8 mil = 0.20mm) for short gaps (<= 100 mil)
    if (rt.length <= 150) {
      const m = await eda.pcb_PrimitiveLine.create('GND', 1, x1, y1, x2, y2, 8, false);
      if (m) addedGndStubs++;
    } else {
      // Longer GND hop: connect via a 12/20 mil GND via near start/end onto Bottom plane
      const mv = await eda.pcb_PrimitiveVia.create('GND', x1, y1, 12, 20);
      if (mv) addedGndVias++;
    }
  }

  // 3. Also check pour objects & rebuild
  const pours = await eda.pcb_PrimitivePour.getAll().catch(() => []);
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
  layers: v.layerIds,
  o1t: v.obj1Type, o2t: v.obj2Type,
  distMm: Number(((v.minDistance || 0) * 0.0254).toFixed(3)),
  clrMm: Number(((v.clearance || 0) * 0.0254).toFixed(3)),
}));
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

// Verify pour count & copper fill count
const pourCount = (await eda.pcb_PrimitivePour.getAll().catch(() => [])).length;
const regionCount = (await eda.pcb_PrimitiveRegion.getAll().catch(() => [])).length;
const fillCount = (await eda.pcb_PrimitiveFill.getAll().catch(() => [])).length;

return {
  fixedHoleTracks, addedGndStubs, addedGndVias,
  saved, totalLines, totalVias, pourCount, regionCount, fillCount,
  ratlines: ratsFinal?.total ?? null,
  ratsItems: ratsFinal?.items || [],
  drcCount: list.length,
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
if (!r.ok) {
  console.error('MIC4B FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));
